/**
Sentinel <option> value that reveals the free-text model field.
*/
export const OTHER_MODEL = '__other__';

export type ModelOption = {value: string; label: string};

/**
 Builds the model dropdown. `available` is the provider's list, or null when listing failed.
 A saved model that is not offered stays selectable (flagged) so the setting is never silently changed.
 */
export function buildModelOptions(available: string[] | null, saved: string): {options: ModelOption[]; selected: string} {
    const options: ModelOption[] = (available ?? []).map(id => ({value: id, label: id}));
    if (saved !== '' && !(available ?? []).includes(saved)) {
        const label = available === null ? saved : `${saved} (not offered by this provider)`;
        options.unshift({value: saved, label});
    }

    options.push({value: OTHER_MODEL, label: 'Other (type a model id)…'});
    const selected = saved === '' ? options[0].value : saved;
    return {options, selected};
}
