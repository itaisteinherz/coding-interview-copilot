import {
    activeClass,
    lineClass,
    type CodeEditor,
    type EditorEvent,
    type HoverMark,
    type LineMark,
} from './codemirror.js';
import {solidColour} from './style.js';

// Structural types expose ONLY getters, listeners, the decorations API and reveal
// (scrolls this viewer only), so the compiler rejects any call to an editor/model
// mutator, or to anything that moves the cursor/selection/focus or changes options.
export type Disposable = {
    dispose(): void;
};

export type ModelLike = {
    getValue(): string;
    getLanguageId(): string;
    getVersionId(): number;
    getLineCount(): number;
    isDisposed(): boolean;
    onDidChangeContent(cb: () => void): Disposable;
    onDidChangeLanguage(cb: () => void): Disposable;
    onWillDispose(cb: () => void): Disposable;
};

/**
Monaco IModelDeltaDecoration, reduced to the fields the bridge sets.
*/
export type DecorationLike = {
    range: {startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number};
    options: {
        isWholeLine: true;
        className: string;
        linesDecorationsClassName: string;
        hoverMessage?: {value: string; isTrusted: false};
        // A mark on the scrollbar; position 4 is monaco.editor.OverviewRulerLane.Right.
        overviewRuler?: {color: string; position: 4};
    };
};

export type DecorationsCollectionLike = {
    set(decorations: readonly DecorationLike[]): unknown;
    clear(): void;
};

export type EditorLike = {
    getModel(): ModelLike | null;
    onDidChangeModel(cb: () => void): Disposable;
    // Local to this editor: decorations are not part of the text and are not sent to Rustpad.
    createDecorationsCollection(): DecorationsCollectionLike;
    // Scrolls this viewer only; the cursor and selection stay where they are.
    revealLinesInCenterIfOutsideViewport(startLineNumber: number, endLineNumber: number): void;
};

export type MonacoLike = {
    editor: {
        getEditors(): EditorLike[];
        getModels(): ModelLike[];
        onDidCreateModel(cb: (model: ModelLike) => void): Disposable;
    };
};

/**
The model shown in the first editor, else the first live model, else null.
*/
export function findActiveModel(monaco: MonacoLike): ModelLike | null {
    const fromEditor = monaco.editor.getEditors()[0]?.getModel();
    return fromEditor && !fromEditor.isDisposed() ? fromEditor : monaco.editor.getModels().find(m => !m.isDisposed()) ?? null;
}

/**
Hover text is Markdown: backslash-escape ASCII punctuation and entity-encode `&`, `<`, `>`
so issue text renders literally and never as HTML or links.
*/
function escapeHover(text: string): string {
    return text
        .replaceAll(/[!"#$%'()*+,\-./:;=?@[\\\]^_`{|}~]/gu, String.raw`\$&`)
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;');
}

function makeDecorationSlot() {
    let current: {editor: EditorLike; collection: DecorationsCollectionLike} | null = null;
    return {
        set(editor: EditorLike | undefined, decorations: readonly DecorationLike[]) {
            if (!editor || decorations.length === 0) {
                current?.collection.clear();
                return;
            }

            if (current?.editor !== editor) {
                current?.collection.clear();
                current = {editor, collection: editor.createDecorationsCollection()};
            }

            current.collection.set(decorations);
        },
        clear() {
            current?.collection.clear();
            current = null;
        },
        editor: () => current?.editor,
    };
}

function toIssueDecoration({
    start, end, kind, message,
}: LineMark): DecorationLike {
    return {
        range: {
            startLineNumber: start, startColumn: 1, endLineNumber: end, endColumn: 1,
        },
        options: {
            isWholeLine: true,
            className: lineClass(kind),
            linesDecorationsClassName: `cic-bar cic-${kind}`,
            hoverMessage: {value: escapeHover(message), isTrusted: false},
            overviewRuler: {color: solidColour[kind], position: 4},
        },
    };
}

function toHoverDecoration({start, end, kind}: HoverMark): DecorationLike {
    return {
        range: {
            startLineNumber: start, startColumn: 1, endLineNumber: end, endColumn: 1,
        },
        options: {
            isWholeLine: true,
            className: activeClass(kind),
            linesDecorationsClassName: `cic-bar-active cic-${kind}`,
        },
    };
}

/**
CodeEditor adapter for Monaco (`window.monaco`), managing active-model tracking,
two separate decoration slots (issues and hover), and read-only viewport reveal.
*/
export function monacoEditor(monaco: MonacoLike): CodeEditor {
    let isDisposed = false;
    let model: ModelLike | null = null;
    let modelSubs: Disposable[] = [];
    let reattachTimer: ReturnType<typeof setTimeout> | undefined;
    const editorSubs = new Map<EditorLike, Disposable>();
    const listeners = new Set<(event: EditorEvent) => void>();
    const issueSlot = makeDecorationSlot();
    const hoverSlot = makeDecorationSlot();

    const emit = (event: EditorEvent) => {
        for (const cb of listeners) {
            cb(event);
        }
    };

    const shownIn = (m: ModelLike) => monaco.editor.getEditors().find(ed => ed.getModel() === m);

    const clearModelSubs = () => {
        for (const s of modelSubs) {
            s.dispose();
        }

        modelSubs = [];
    };

    const scheduleReattach = () => {
        clearTimeout(reattachTimer);
        // OnDidCreateModel fires before editor.setModel, and onWillDispose before the
        // disposed flag is set; look again next tick (fallback to onDidChangeModel).
        reattachTimer = setTimeout(attach, 0);
    };

    const watchEditors = () => {
        for (const ed of monaco.editor.getEditors()) {
            if (!editorSubs.has(ed)) {
                editorSubs.set(ed, ed.onDidChangeModel(attach));
            }
        }
    };

    function attach(): void {
        if (isDisposed) {
            return;
        }

        watchEditors();
        const next = findActiveModel(monaco);
        if (next === model && (!next?.isDisposed())) {
            // Same model, but now in a different editor: decorations are per editor.
            if (next) {
                const ed = shownIn(next);
                if ((issueSlot.editor() !== undefined && ed !== issueSlot.editor())
                    || (hoverSlot.editor() !== undefined && ed !== hoverSlot.editor())) {
                    emit('view');
                }
            }

            return;
        }

        clearModelSubs();
        model = next;
        if (!next) {
            return;
        }

        modelSubs = [
            next.onDidChangeContent(() => {
                emit('content');
            }),
            next.onDidChangeLanguage(() => {
                emit('language');
            }),
            next.onWillDispose(scheduleReattach),
        ];
        emit('model');
    }

    const modelCreatedSub = monaco.editor.onDidCreateModel(scheduleReattach);
    attach();

    const liveModel = () => (model && !model.isDisposed() ? model : null);

    return {
        read() {
            const m = liveModel();
            if (!m) {
                return null;
            }

            return {
                code: m.getValue(),
                language: m.getLanguageId(),
                versionId: m.getVersionId(),
            };
        },
        lineCount() {
            const m = liveModel();
            return m ? m.getLineCount() : 0;
        },
        onChange(cb) {
            listeners.add(cb);
            return () => {
                listeners.delete(cb);
            };
        },
        setHighlights(lines) {
            const m = liveModel();
            if (!m || lines.length === 0) {
                issueSlot.set(undefined, []);
                return;
            }

            issueSlot.set(shownIn(m), lines.map(l => toIssueDecoration(l)));
        },
        setHover(range) {
            const m = liveModel();
            if (!m || !range) {
                hoverSlot.set(undefined, []);
                return;
            }

            hoverSlot.set(shownIn(m), [toHoverDecoration(range)]);
        },
        reveal(start, end) {
            const m = liveModel();
            if (!m) {
                return;
            }

            shownIn(m)?.revealLinesInCenterIfOutsideViewport(start, end);
        },
        refresh: attach,
        dispose() {
            isDisposed = true;
            listeners.clear();
            clearModelSubs();
            modelCreatedSub.dispose();
            for (const s of editorSubs.values()) {
                s.dispose();
            }

            editorSubs.clear();
            clearTimeout(reattachTimer);
            issueSlot.clear();
            hoverSlot.clear();
            model = null;
        },
    };
}
