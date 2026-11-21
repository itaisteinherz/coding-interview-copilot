import {describe, expect, it} from 'vitest';
import {clock} from '../src/shared/clock.js';

describe('clock', () => {
    it('m:ss under an hour, h:mm:ss from an hour', () => {
        expect(clock(724_000)).toBe('12:04');
        expect(clock(3_723_000)).toBe('1:02:03');
        expect(clock(0)).toBe('0:00');
        expect(clock(59_999)).toBe('0:59');
    });
});
