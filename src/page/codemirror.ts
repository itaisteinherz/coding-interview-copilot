import {makeOverlay, type OverlayBox} from './overlay.js';
import type {ActiveKind} from './style.js';

// CodeMirror 5 and 6 adapters for the page bridge. Like find-model.ts, the structural types expose ONLY
// getters, listeners, line classes (CodeMirror 5) and scrolling this viewer, so the compiler rejects any
// call that edits the text or moves the cursor, selection or focus. CodeMirror 6 is never sent a
// transaction (no `dispatch`) and its content DOM is only read and observed, never changed.

type IssueKind = 'integrity' | 'error' | 'warning' | 'info';
type LineMark = {start: number; end: number; kind: IssueKind; message: string};
type HoverMark = {start: number; end: number; kind: ActiveKind};

export type CodeEditor = {
    read(): {code: string; language: string; versionId: number};
    onChange(cb: () => void): () => void;
    setHighlights(lines: LineMark[]): void;
    setHover(range: HoverMark | null): void;
    reveal(start: number, end: number): void; // Scroll this viewer only
    dispose(): void;
};

type Cm5LineHandle = unknown;
type Cm5Like = {
    getValue(): string;
    getOption(name: 'mode'): unknown;
    changeGeneration(): number;
    on(event: 'change', cb: () => void): void;
    off(event: 'change', cb: () => void): void;
    // Local: a class on the line's background element, not part of the text.
    addLineClass(line: number, where: 'background', cls: string): Cm5LineHandle;
    removeLineClass(line: Cm5LineHandle, where: 'background', cls: string): void;
    // Scrolls this viewer only; the cursor stays where it is.
    scrollIntoView(range: {from: {line: number; ch: number}; to: {line: number; ch: number}}, margin: number): void;
};

type Cm6DocLike = {toString(): string; readonly lines: number; line(n: number): {from: number}};
type Cm6ViewLike = {
    readonly state: {readonly doc: Cm6DocLike};
    // Read (language, left edge) and observed only.
    readonly contentDOM: Node & {readonly dataset: DOMStringMap; readonly offsetLeft: number};
    readonly scrollDOM: HTMLElement;
    readonly documentTop: number;
    lineBlockAt(pos: number): {top: number; height: number};
};

// A doc change outside the viewport leaves the content DOM alone, so it is also checked on this interval.
const DOC_POLL_MS = 1000;

const isFn = (v: unknown) => typeof v === 'function';

function isCm6View(v: unknown): v is Cm6ViewLike {
    const view = v as Partial<Cm6ViewLike> | undefined;
    return isFn(view?.lineBlockAt) && isFn(view?.state?.doc?.line) && Boolean(view?.scrollDOM) && Boolean(view?.contentDOM);
}

function isCm5(v: unknown): v is Cm5Like {
    const cm = v as Partial<Cm5Like> | undefined;
    return isFn(cm?.getValue) && isFn(cm?.addLineClass) && isFn(cm?.changeGeneration) && isFn(cm?.on);
}

type Cm6Host = {cmTile?: {view?: unknown}; cmView?: {rootView?: {view?: unknown}; view?: unknown}};

/**
The first CodeMirror 6 view (from `.cm-content`: `cmTile.view` since 6.39, else `cmView.rootView.view`
or `cmView.view`), else the first CodeMirror 5 instance (`.CodeMirror` element's `CodeMirror`), else null.
*/
export function findCodeMirror(doc: Document): CodeEditor | null {
    for (const element of doc.querySelectorAll('.cm-content')) {
        const host = element as Cm6Host;
        const view = [host.cmTile?.view, host.cmView?.rootView?.view, host.cmView?.view].find(v => isCm6View(v));
        if (view) {
            return cm6Editor(view);
        }
    }

    for (const element of doc.querySelectorAll('.CodeMirror')) {
        const cm = (element as {CodeMirror?: unknown}).CodeMirror;
        if (isCm5(cm)) {
            return cm5Editor(cm);
        }
    }

    return null;
}

const lineClass = (kind: IssueKind) => `cic-line cic-${kind}`;
const activeClass = (kind: ActiveKind) => `cic-active cic-${kind}`;

function cm5Editor(cm: Cm5Like): CodeEditor {
    type Added = {handle: Cm5LineHandle; cls: string};
    let issueClasses: Added[] = [];
    let hoverClasses: Added[] = [];
    const listeners = new Set<() => void>();
    const onCmChange = () => {
        for (const cb of listeners) {
            cb();
        }
    };

    // By line handle, so a class added before an edit is removed from the line it moved with.
    const add = (start: number, end: number, cls: string): Added[] => {
        const added: Added[] = [];
        for (let line = start; line <= end; line++) {
            added.push({handle: cm.addLineClass(line - 1, 'background', cls), cls});
        }

        return added;
    };

    const remove = (added: Added[]) => {
        for (const {handle, cls} of added) {
            cm.removeLineClass(handle, 'background', cls);
        }
    };

    const setHover = (range: HoverMark | null) => {
        remove(hoverClasses);
        hoverClasses = range ? add(range.start, range.end, activeClass(range.kind)) : [];
    };

    return {
        read() {
            const mode = cm.getOption('mode');
            const name = typeof mode === 'string' ? mode : (mode as {name?: unknown} | null)?.name;
            return {code: cm.getValue(), language: typeof name === 'string' && name !== '' ? name : 'plaintext', versionId: cm.changeGeneration()};
        },
        onChange(cb) {
            if (listeners.size === 0) {
                cm.on('change', onCmChange);
            }

            listeners.add(cb);
            return () => {
                listeners.delete(cb);
                if (listeners.size === 0) {
                    cm.off('change', onCmChange);
                }
            };
        },
        setHighlights(lines) {
            remove(issueClasses);
            issueClasses = lines.flatMap(l => add(l.start, l.end, lineClass(l.kind)));
        },
        setHover,
        reveal(start, end) {
            cm.scrollIntoView({from: {line: start - 1, ch: 0}, to: {line: end - 1, ch: 0}}, 40);
        },
        dispose() {
            remove(issueClasses);
            issueClasses = [];
            setHover(null);
            listeners.clear();
            cm.off('change', onCmChange);
        },
    };
}

function cm6Editor(view: Cm6ViewLike): CodeEditor {
    const overlay = makeOverlay(view.scrollDOM);
    let issues: LineMark[] = [];
    let hover: HoverMark | null = null;
    let versionDoc = view.state.doc;
    let version = 1;
    let notifiedDoc = view.state.doc;
    const listeners = new Set<() => void>();
    let mutations: MutationObserver | null = null;
    let docPoll: ReturnType<typeof setInterval> | undefined;
    let resize: ResizeObserver | null = null;

    const versionId = () => {
        if (view.state.doc !== versionDoc) {
            versionDoc = view.state.doc;
            version++;
        }

        return version;
    };

    // The scroller's content coordinates of document top: block tops are relative to it.
    const docOffset = () => view.documentTop - view.scrollDOM.getBoundingClientRect().top + view.scrollDOM.scrollTop;
    const span = (start: number, end: number) => {
        const {doc} = view.state;
        const first = view.lineBlockAt(doc.line(start).from);
        const last = view.lineBlockAt(doc.line(Math.min(end, doc.lines)).from);
        const offset = docOffset();
        return {top: first.top + offset, bottom: last.top + last.height + offset};
    };

    const render = () => {
        const {lines} = view.state.doc;
        const marks = [
            ...issues.map(l => ({...l, className: lineClass(l.kind)})),
            ...(hover ? [{...hover, className: activeClass(hover.kind)}] : []),
        ].filter(m => m.start <= lines);
        const left = marks.length > 0 ? view.contentDOM.offsetLeft : 0;
        const boxes: OverlayBox[] = marks.map(m => {
            const {top, bottom} = span(m.start, m.end);
            return {
                top, height: bottom - top, left, className: m.className,
            };
        });
        if (!resize && boxes.length > 0) {
            resize = new ResizeObserver(render);
            resize.observe(view.scrollDOM);
        }

        overlay.render(boxes);
    };

    const checkDoc = () => {
        if (view.state.doc === notifiedDoc) {
            return;
        }

        notifiedDoc = view.state.doc;
        render();
        for (const cb of listeners) {
            cb();
        }
    };

    const stopWatching = () => {
        mutations?.disconnect();
        mutations = null;
        clearInterval(docPoll);
    };

    return {
        read() {
            const {language} = view.contentDOM.dataset;
            return {code: view.state.doc.toString(), language: language ?? 'plaintext', versionId: versionId()};
        },
        onChange(cb) {
            if (!mutations) {
                notifiedDoc = view.state.doc;
                mutations = new MutationObserver(checkDoc);
                mutations.observe(view.contentDOM, {characterData: true, childList: true, subtree: true});
                docPoll = setInterval(checkDoc, DOC_POLL_MS);
            }

            listeners.add(cb);
            return () => {
                listeners.delete(cb);
                if (listeners.size === 0) {
                    stopWatching();
                }
            };
        },
        setHighlights(lines) {
            issues = lines;
            render();
        },
        setHover(range) {
            hover = range;
            render();
        },
        reveal(start, end) {
            const {doc} = view.state;
            if (start > doc.lines) {
                return;
            }

            const {top, bottom} = span(start, end);
            const scroller = view.scrollDOM;
            const viewTop = scroller.scrollTop;
            if (top >= viewTop && bottom <= viewTop + scroller.clientHeight) {
                return;
            }

            scroller.scrollTop = Math.max(0, ((top + bottom) / 2) - (scroller.clientHeight / 2));
        },
        dispose() {
            listeners.clear();
            stopWatching();
            resize?.disconnect();
            resize = null;
            issues = [];
            hover = null;
            overlay.render([]);
        },
    };
}
