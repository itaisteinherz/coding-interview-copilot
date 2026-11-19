import {vi} from 'vitest';

// Text, cursor, selection, focus, option and model-swap calls: any call fails the test.
const MUTATORS = [
    'setValue',
    'applyEdits',
    'pushEditOperations',
    'executeEdits',
    'pushUndoStop',
    'setModel',
    'setSelection',
    'setSelections',
    'setPosition',
    'focus',
    'trigger',
    'updateOptions',
];

export type FakeCollection = {set: ReturnType<typeof vi.fn>; clear: ReturnType<typeof vi.fn>};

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
        getLineCount: () => value.split('\n').length,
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
    const collections: FakeCollection[] = [];
    const editorCalls: string[] = [];
    const editorTarget: Record<string, unknown> = {
        getModel: () => editorModel ?? null,
        createDecorationsCollection: vi.fn(() => {
            const c: FakeCollection = {set: vi.fn(), clear: vi.fn()};
            collections.push(c);
            return c;
        }),
        revealLinesInCenterIfOutsideViewport: vi.fn(),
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
        editorTarget[m] = () => {
            throw new Error('MUTATION');
        };
    }

    // Logs every method called on the editor, by name (including the MUTATION ones).
    const editor = new Proxy(editorTarget, {
        get(target, key) {
            const v = target[key as string];
            return typeof v === 'function' && typeof key === 'string'
                ? (...args: unknown[]) => {
                    editorCalls.push(key);
                    return (v as (...a: unknown[]) => unknown)(...args);
                }
                : v;
        },
    });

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
        editor: editorTarget as any,
        collections,
        editorCalls,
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
