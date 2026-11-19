import {describe, expect, it} from 'vitest';
import {syncBaseUrlField} from '../src/options/provider.js';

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
