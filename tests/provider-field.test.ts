import {describe, expect, it} from 'vitest';
import {localPermissionPattern, syncBaseUrlField, syncKeyField} from '../src/options/provider.js';

describe('syncBaseUrlField', () => {
    it('makes the base URL read-only for a preset provider and editable for Custom', () => {
        const input = document.createElement('input');
        syncBaseUrlField(input, 'together');
        expect(input.readOnly).toBe(true);
        expect(input.title).toContain('Custom');
        syncBaseUrlField(input, 'custom');
        expect(input.readOnly).toBe(false);
        expect(input.title).toBe('');
        syncBaseUrlField(input, 'openai');
        expect(input.readOnly).toBe(true);
    });
});

describe('syncKeyField', () => {
    const fields = () => ({
        label: document.createElement('label'),
        input: document.createElement('input'),
        test: document.createElement('button'),
        note: document.createElement('p'),
    });

    it('hides the API key field and shows the local note for a local provider', () => {
        const f = fields();
        syncKeyField(f, 'http://localhost:11434/v1');
        expect(f.label.hidden).toBe(true);
        expect(f.input.hidden).toBe(true);
        expect(f.note.hidden).toBe(false);
        expect(f.note.textContent).toBe('Runs on this computer: the candidate\'s code never leaves it. Start the app and load a model first.');
        expect(f.test.textContent).toBe('Test model');
    });

    it('shows the API key field for a hosted provider', () => {
        const f = fields();
        syncKeyField(f, 'http://127.0.0.1:1234/v1');
        syncKeyField(f, 'https://api.anthropic.com');
        expect(f.label.hidden).toBe(false);
        expect(f.input.hidden).toBe(false);
        expect(f.note.hidden).toBe(true);
        expect(f.test.textContent).toBe('Test key');
    });
});

describe('localPermissionPattern', () => {
    it('is the origin pattern of a local base URL, and null otherwise', () => {
        expect(localPermissionPattern('http://localhost:11434/v1')).toBe('http://localhost:11434/*');
        expect(localPermissionPattern('http://127.0.0.1:1234/v1')).toBe('http://127.0.0.1:1234/*');
        expect(localPermissionPattern('https://api.openai.com/v1')).toBeNull();
    });
});
