// Structural types expose ONLY getters and listeners, so the compiler rejects
// any call to an editor/model mutator.
export type Disposable = {
    dispose(): void;
};

export type ModelLike = {
    getValue(): string;
    getLanguageId(): string;
    getVersionId(): number;
    isDisposed(): boolean;
    onDidChangeContent(cb: () => void): Disposable;
    onDidChangeLanguage(cb: () => void): Disposable;
    onWillDispose(cb: () => void): Disposable;
};

export type EditorLike = {
    getModel(): ModelLike | null;
    onDidChangeModel(cb: () => void): Disposable;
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
