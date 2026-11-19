import {describe, expect, it} from 'vitest';
import {OTHER_MODEL, buildModelOptions} from '../src/options/models.js';

describe('buildModelOptions', () => {
    it('lists the provider models and selects the saved one', () => {
        expect(buildModelOptions(['a', 'b'], 'b')).toEqual({
            options: [
                {value: 'a', label: 'a'},
                {value: 'b', label: 'b'},
                {value: OTHER_MODEL, label: 'Other (type a model id)…'},
            ],
            selected: 'b',
        });
    });

    it('keeps a saved model the provider does not offer, flagged', () => {
        const r = buildModelOptions(['a'], 'gone');
        expect(r.options[0]).toEqual({value: 'gone', label: 'gone (not offered by this provider)'});
        expect(r.selected).toBe('gone');
    });

    it('selects the first model when nothing is saved', () => {
        expect(buildModelOptions(['a', 'b'], '').selected).toBe('a');
    });

    it('falls back to "Other" when the provider lists nothing', () => {
        const r = buildModelOptions([], '');
        expect(r.options).toEqual([{value: OTHER_MODEL, label: 'Other (type a model id)…'}]);
        expect(r.selected).toBe(OTHER_MODEL);
    });

    it('keeps the saved model selectable when listing failed', () => {
        const r = buildModelOptions(null, 'my-model');
        expect(r.options.map(o => o.value)).toEqual(['my-model', OTHER_MODEL]);
        expect(r.options[0].label).toBe('my-model');
        expect(r.selected).toBe('my-model');
    });
});
