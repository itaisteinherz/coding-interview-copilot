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
