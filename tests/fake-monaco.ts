import { vi } from "vitest";

const MUTATORS = ["setValue", "applyEdits", "pushEditOperations", "executeEdits", "setModel", "setSelection", "setPosition", "focus", "trigger"];

export type FakeModel = ReturnType<typeof makeModel>;

export function makeModel(code: string, language = "javascript") {
  let value = code;
  let version = 1;
  let disposed = false;
  const changeCbs: Array<() => void> = [];
  const disposeCbs: Array<() => void> = [];
  const sub = (arr: Array<() => void>) => (cb: () => void) => {
    arr.push(cb);
    return { dispose: () => void arr.splice(arr.indexOf(cb), 1) };
  };
  const model: Record<string, unknown> = {
    getValue: () => value,
    getLanguageId: () => language,
    getVersionId: () => version,
    isDisposed: () => disposed,
    onDidChangeContent: vi.fn(sub(changeCbs)),
    onWillDispose: vi.fn(sub(disposeCbs)),
    // test-side drivers
    _edit(next: string) {
      value = next;
      version++;
      [...changeCbs].forEach((cb) => cb());
    },
    _dispose() {
      [...disposeCbs].forEach((cb) => cb());
      disposed = true;
    },
    _listenerCount: () => changeCbs.length + disposeCbs.length,
  };
  for (const m of MUTATORS) model[m] = () => { throw new Error("MUTATION"); };
  return model as any;
}

export function makeMonaco(models: FakeModel[], editorModel?: FakeModel | null) {
  const createCbs: Array<(m: FakeModel) => void> = [];
  const editor: Record<string, unknown> = { getModel: () => editorModel ?? null };
  for (const m of MUTATORS) editor[m] = () => { throw new Error("MUTATION"); };
  const editorNs: Record<string, unknown> = {
    getEditors: () => (editorModel === undefined ? [] : [editor]),
    getModels: () => models,
    onDidCreateModel: vi.fn((cb: (m: FakeModel) => void) => {
      createCbs.push(cb);
      return { dispose: () => void createCbs.splice(createCbs.indexOf(cb), 1) };
    }),
  };
  for (const m of MUTATORS) editorNs[m] = () => { throw new Error("MUTATION"); };
  return {
    monaco: { editor: editorNs } as any,
    setEditorModel(m: FakeModel) { editorModel = m; },
    fireCreate(m: FakeModel) { models.push(m); createCbs.forEach((cb) => cb(m)); },
    createListenerCount: () => createCbs.length,
  };
}
