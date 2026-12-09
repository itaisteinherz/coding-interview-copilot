import {describe, expect, it} from 'vitest';
import {failureText} from '../src/options/main.js';
import {OTHER_MODEL, buildModelOptions, withoutSnapshots} from '../src/options/models.js';
import {localPermissionPattern} from '../src/options/provider.js';

describe('failureText', () => {
    it('leads with a plain headline instead of the internal kind', () => {
        expect(failureText({kind: 'auth', message: '401 Incorrect API key provided: sk-proj-***0000. You can find your API key at https://platform.openai.com/account/api-keys.'}))
            .toBe('API key rejected: 401 Incorrect API key provided: sk-proj-***0000. You can find your API key at https://platform.openai.com/account/api-keys.');
        const notOffered = 'Model "gpt-nope-9" isn\'t offered by this provider.';
        expect(failureText({kind: 'bad-model', message: notOffered})).toBe(`Model settings not accepted: ${notOffered}`);
    });

    it('ends with a full stop, once', () => {
        expect(failureText({kind: 'network', message: 'Connection error'})).toBe('Couldn\'t reach the provider: Connection error.');
        expect(failureText({kind: 'network', message: '  '})).toBe('Couldn\'t reach the provider.');
    });
});

describe('withoutSnapshots', () => {
    const ids = ['gpt-5', 'gpt-5-2025-08-07', 'gpt-5.4-mini', 'gpt-5.4-mini-2026-03-17', 'gpt-6.2-astra', 'claude-opus-4-5-20251101', 'claude-opus-5-5', 'only-dated-2026-01-02'];

    it('drops a dated snapshot when its plain id is listed, and keeps the rest in order', () => {
        expect(withoutSnapshots(ids, '')).toEqual(['gpt-5', 'gpt-5.4-mini', 'gpt-6.2-astra', 'claude-opus-4-5-20251101', 'claude-opus-5-5', 'only-dated-2026-01-02']);
    });

    it('drops an Anthropic-style dated id when its plain id is listed', () => {
        expect(withoutSnapshots(['claude-x-1', 'claude-x-1-20260101'], '')).toEqual(['claude-x-1']);
    });

    it('keeps the saved model even when it is a hidden snapshot, so the setting is not changed', () => {
        expect(withoutSnapshots(ids, 'gpt-5-2025-08-07')).toContain('gpt-5-2025-08-07');
        const {options, selected} = buildModelOptions(ids, 'gpt-5-2025-08-07');
        expect(selected).toBe('gpt-5-2025-08-07');
        expect(options.find(o => o.value === 'gpt-5-2025-08-07')?.label).toBe('gpt-5-2025-08-07');
    });
});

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

describe('localPermissionPattern', () => {
    it('is the origin pattern of a local base URL, and null otherwise', () => {
        expect(localPermissionPattern('http://localhost:11434/v1')).toBe('http://localhost:11434/*');
        expect(localPermissionPattern('http://127.0.0.1:1234/v1')).toBe('http://127.0.0.1:1234/*');
        expect(localPermissionPattern('https://api.openai.com/v1')).toBeNull();
    });
});
