import {describe, expect, it} from 'vitest';
import {failureText} from '../src/options/main.js';
import {withoutSnapshots, buildModelOptions} from '../src/options/models.js';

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
