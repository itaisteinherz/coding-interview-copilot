import {describe, expect, it} from 'vitest';
import {findActiveModel} from '../src/page/find-model.js';
import {makeModel, makeMonaco} from './fake-monaco.js';

describe('findActiveModel', () => {
    it('returns the first editor\'s model when an editor exists', () => {
        const a = makeModel('a');
        const b = makeModel('b');
        expect(findActiveModel(makeMonaco([a, b], b).monaco)).toBe(b);
    });
    it('falls back to the first non-disposed model with no editor', () => {
        const a = makeModel('a');
        const b = makeModel('b');
        a._dispose();
        expect(findActiveModel(makeMonaco([a, b]).monaco)).toBe(b);
    });
    it('returns null with no models', () => {
        expect(findActiveModel(makeMonaco([]).monaco)).toBeNull();
    });
    it('skips a disposed or null editor model', () => {
        const a = makeModel('a');
        const d = makeModel('d');
        d._dispose();
        expect(findActiveModel(makeMonaco([a, d], d).monaco)).toBe(a);
        expect(findActiveModel(makeMonaco([a], null).monaco)).toBe(a);
    });
});
