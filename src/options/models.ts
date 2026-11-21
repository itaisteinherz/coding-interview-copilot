/**
Sentinel <option> value that reveals the free-text model field.
*/
export const OTHER_MODEL = '__other__';

export type ModelOption = {value: string; label: string};

/**
 Builds the model dropdown. `available` is the provider's list, or null when listing failed; dated snapshots of a
 listed model are left out.
 A saved model that is not offered stays selectable (flagged) so the setting is never silently changed.
 */
// A dated snapshot id: OpenAI's `gpt-5-2025-08-07`, Anthropic's `claude-opus-4-5-20251101`.
const SNAPSHOT = /^(?<base>.+)-(?:\d{4}-\d{2}-\d{2}|\d{8})$/u;

/**
The ids without dated snapshots whose plain id is also listed (`gpt-5-2025-08-07` next to `gpt-5`), so the
dropdown is not twice as long. A snapshot with no plain id stays, and so does the saved model.
*/
export function withoutSnapshots(ids: string[], saved: string): string[] {
    const listed = new Set(ids);
    return ids.filter(id => {
        const base = SNAPSHOT.exec(id)?.groups?.base;
        return id === saved || base === undefined || !listed.has(base);
    });
}

export function buildModelOptions(available: string[] | null, saved: string): {options: ModelOption[]; selected: string} {
    const options: ModelOption[] = withoutSnapshots(available ?? [], saved).map(id => ({value: id, label: id}));
    if (saved !== '' && !(available ?? []).includes(saved)) {
        const label = available === null ? saved : `${saved} (not offered by this provider)`;
        options.unshift({value: saved, label});
    }

    options.push({value: OTHER_MODEL, label: 'Other (type a model id)…'});
    const selected = saved === '' ? options[0].value : saved;
    return {options, selected};
}
