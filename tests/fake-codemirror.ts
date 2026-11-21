import {vi} from 'vitest';

// Text, cursor, selection, focus, option and transaction calls: any call fails the test.
const CM5_MUTATORS = ['setValue', 'replaceRange', 'replaceSelection', 'setCursor', 'setSelection', 'setOption', 'operation', 'execCommand', 'focus'];
const CM6_MUTATORS = ['dispatch', 'update', 'setState', 'focus', 'scrollIntoView'];

const throwing = (target: Record<string, unknown>, names: string[]) => {
    for (const name of names) {
        target[name] = () => {
            throw new Error(`MUTATION: ${name}`);
        };
    }
};

/**
A CodeMirror 5 instance on a `.CodeMirror` element (as `element.CodeMirror`). Line classes are kept per
line handle in `classes`, as "<line>|<where>|<class>" for handles still on their line.
*/
export function makeCm5(doc: Document, code: string, mode: unknown = 'python') {
    let value = code;
    let generation = 1;
    const changeCbs = new Set<(...args: unknown[]) => void>();
    // One handle per line; `_edit` re-creates them, like CodeMirror detaching the handles of replaced lines.
    let handles: Array<{line: number}> = [];
    const resetHandles = () => {
        handles = value.split('\n').map((_, line) => ({line}));
    };

    resetHandles();
    const classes = new Map<{line: number}, Set<string>>();
    const cm: Record<string, unknown> = {
        getValue: () => value,
        getOption: (name: string) => (name === 'mode' ? mode : undefined),
        changeGeneration: vi.fn((...args: unknown[]) => {
            if (args.length > 0) {
                throw new Error('changeGeneration(closeEvent) splits the undo history');
            }

            return generation;
        }),
        lineCount: () => value.split('\n').length,
        on: vi.fn((event: string, cb: (...args: unknown[]) => void) => event === 'change' && changeCbs.add(cb)),
        off: vi.fn((event: string, cb: (...args: unknown[]) => void) => event === 'change' && changeCbs.delete(cb)),
        addLineClass: vi.fn((line: number, where: string, cls: string) => {
            const handle = handles[line];
            const set = classes.get(handle) ?? new Set();
            set.add(`${where}|${cls}`);
            classes.set(handle, set);
            return handle;
        }),
        removeLineClass: vi.fn((handle: {line: number}, where: string, cls: string) => {
            if (typeof handle !== 'object') {
                throw new TypeError('removeLineClass by line number would hit whatever line moved there');
            }

            classes.get(handle)?.delete(`${where}|${cls}`);
        }),
        scrollIntoView: vi.fn(),
    };
    throwing(cm, CM5_MUTATORS);
    const element = doc.createElement('div');
    element.className = 'CodeMirror';
    Object.assign(element, {CodeMirror: cm});
    doc.body.append(element);
    return {
        cm: cm as any,
        element,
        /**
        Line classes on live handles, as "<line>|<where>|<class>" (1-based lines), sorted.
        */
        classes: () => [...classes].filter(([h]) => handles.includes(h)).flatMap(([h, set]) => [...set].map(c => `${h.line + 1}|${c}`)).sort(),
        listenerCount: () => changeCbs.size,
        _edit(next: string) {
            value = next;
            generation++;
            resetHandles();
            for (const cb of changeCbs) {
                cb(cm, {});
            }
        },
    };
}

const px = (v: string) => Number(v.replace(/px$/u, ''));

type FakeDoc = {toString(): string; lines: number; line(n: number): {from: number; number: number}};

function makeDoc(text: string): FakeDoc {
    const lines = text.split('\n');
    const starts: number[] = [];
    let at = 0;
    for (const l of lines) {
        starts.push(at);
        at += l.length + 1;
    }

    return {
        toString: () => text,
        lines: lines.length,
        line(n: number) {
            if (n < 1 || n > lines.length) {
                throw new RangeError(`Invalid line number ${n}`);
            }

            return {from: starts[n - 1], number: n};
        },
    };
}

/**
A CodeMirror 6 EditorView: `.cm-editor > .cm-scroller > .cm-content`, the view reachable from the content
DOM the way a real build exposes it: `cmTile.view` (6.39+), `cmView.rootView.view` or `cmView.view` (older).
Lines are `lineHeight` px tall from document top 0; the scroller is `clientHeight` px tall.
*/
type Cm6Options = {language?: string | null; via?: 'cmTile' | 'rootView' | 'view'; lineHeight?: number; clientHeight?: number};

export function makeCm6(doc: Document, code: string, {
    language = 'python', via = 'cmTile', lineHeight = 20, clientHeight = 100,
}: Cm6Options = {}) {
    let state = {doc: makeDoc(code)};
    const editor = doc.createElement('div');
    editor.className = 'cm-editor';
    const scrollDOM = doc.createElement('div');
    scrollDOM.className = 'cm-scroller';
    const contentDOM = doc.createElement('div');
    contentDOM.className = 'cm-content';
    contentDOM.textContent = code;
    if (language !== null) {
        contentDOM.dataset.language = language;
    }

    let scrollTop = 0;
    Object.defineProperties(scrollDOM, {
        clientHeight: {get: () => clientHeight},
        scrollTop: {
            get: () => scrollTop,
            set(v: number) {
                scrollTop = v;
            },
        },
    });
    scrollDOM.append(contentDOM);
    editor.append(scrollDOM);
    doc.body.append(editor);
    const lineAt = (pos: number) => {
        let n = 1;
        while (n < state.doc.lines && state.doc.line(n + 1).from <= pos) {
            n++;
        }

        return n;
    };

    const view: Record<string, unknown> = {
        get state() {
            return state;
        },
        contentDOM,
        scrollDOM,
        dom: editor,
        // Like the real one: the document's top in client coordinates moves up as the scroller scrolls.
        get documentTop() {
            return -scrollTop;
        },
        lineBlockAt: vi.fn((pos: number) => {
            const n = lineAt(pos);
            return {
                from: state.doc.line(n).from, top: (n - 1) * lineHeight, height: lineHeight, bottom: n * lineHeight,
            };
        }),
    };
    throwing(view, CM6_MUTATORS);
    const exposed = {cmTile: {cmTile: {view}}, rootView: {cmView: {rootView: {view}}}, view: {cmView: {view}}}[via];
    Object.assign(contentDOM, exposed);
    return {
        view: view as any,
        editor,
        scrollDOM,
        contentDOM,
        /**
        The overlay boxes in the scroller, as [top, height, className].
        */
        boxes: () => [...scrollDOM.querySelectorAll<HTMLElement>(':scope > .cic-overlay > *')].map(b => [px(b.style.top), px(b.style.height), b.className]),
        /**
        A doc change in the viewport: new state, and CodeMirror redraws the content DOM.
        */
        _edit(next: string) {
            state = {doc: makeDoc(next)};
            contentDOM.textContent = next;
        },
        /**
        A doc change outside the viewport: new state, but nothing in the content DOM changes.
        */
        _editOffscreen(next: string) {
            state = {doc: makeDoc(next)};
        },
    };
}

/**
A ResizeObserver stand-in (jsdom has none): `fire()` calls every live observer's callback.
*/
export function installResizeObserver() {
    const live = new Set<{cb: () => void; targets: Element[]}>();
    class FakeResizeObserver {
        private readonly entry: {cb: () => void; targets: Element[]};
        constructor(cb: () => void) {
            this.entry = {cb, targets: []};
            live.add(this.entry);
        }

        observe(target: Element) {
            this.entry.targets.push(target);
        }

        disconnect() {
            live.delete(this.entry);
        }
    }

    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    return {
        fire() {
            for (const o of live) {
                o.cb();
            }
        },
        targets: () => [...live].flatMap(o => o.targets),
        liveCount: () => live.size,
    };
}
