import {vi} from 'vitest';

const MUTATORS = ['setValue', 'applyEdits', 'pushEditOperations', 'executeEdits', 'setModel', 'setSelection', 'setPosition', 'focus', 'trigger'];

export type FakeModel = ReturnType<typeof makeModel>;

export function makeModel(code: string, language = 'javascript') {
    let value = code;
    let version = 1;
    let isDisposed = false;
    let language_ = language;
    const changeCbs: Array<() => void> = [];
    const langCbs: Array<() => void> = [];
    const disposeCbs: Array<() => void> = [];
    const sub = (array: Array<() => void>) => (cb: () => void) => {
        array.push(cb);
        return {
            dispose() {
                array.splice(array.indexOf(cb), 1);
            },
        };
    };

    const model: Record<string, unknown> = {
        getValue: () => value,
        getLanguageId: () => language_,
        getVersionId: () => version,
        isDisposed: () => isDisposed,
        onDidChangeContent: vi.fn(sub(changeCbs)),
        onDidChangeLanguage: vi.fn(sub(langCbs)),
        onWillDispose: vi.fn(sub(disposeCbs)),
        // Test-side drivers
        _edit(next: string) {
            value = next;
            version++;
            for (const cb of changeCbs) {
                cb();
            }
        },
        _setLanguage(l: string) {
            language_ = l;
            for (const cb of langCbs) {
                cb();
            }
        },
        _dispose() {
            for (const cb of disposeCbs) {
                cb();
            }

            isDisposed = true;
        },
        _listenerCount: () => changeCbs.length + disposeCbs.length + langCbs.length,
    };
    for (const m of MUTATORS) {
        model[m] = () => {
            throw new Error('MUTATION');
        };
    }

    return model as any;
}

export function makeMonaco(models: FakeModel[], editorModel?: FakeModel | null) {
    const createdCbs: Array<(m: FakeModel) => void> = [];
    const modelCbs: Array<() => void> = [];
    const editor: Record<string, unknown> = {
        getModel: () => editorModel ?? null,
        onDidChangeModel(cb: () => void) {
            modelCbs.push(cb);
            return {
                dispose() {
                    modelCbs.splice(modelCbs.indexOf(cb), 1);
                },
            };
        },
    };
    for (const m of MUTATORS) {
        editor[m] = () => {
            throw new Error('MUTATION');
        };
    }

    const editorNs: Record<string, unknown> = {
        getEditors: () => (editorModel === undefined ? [] : [editor]),
        getModels: () => models,
        onDidCreateModel: vi.fn((cb: (m: FakeModel) => void) => {
            createdCbs.push(cb);
            return {
                dispose() {
                    createdCbs.splice(createdCbs.indexOf(cb), 1);
                },
            };
        }),
    };
    for (const m of MUTATORS) {
        editorNs[m] = () => {
            throw new Error('MUTATION');
        };
    }

    return {
        monaco: {editor: editorNs} as any,
        /**
    Like editor.setModel: swaps the model, then fires onDidChangeModel (unless silent).
    */
        setEditorModel(m: FakeModel, isSilent = false) {
            editorModel = m;
            if (!isSilent) {
                for (const cb of modelCbs) {
                    cb();
                }
            }
        },
        editorListenerCount: () => modelCbs.length,
        fireCreate(m: FakeModel) {
            models.push(m);
            for (const cb of createdCbs) {
                cb(m);
            }
        },
        createListenerCount: () => createdCbs.length,
    };
}
