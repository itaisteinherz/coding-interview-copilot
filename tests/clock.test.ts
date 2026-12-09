import {describe, expect, it} from 'vitest';
import {formatElapsed} from '../src/shared/clock.js';

describe('formatElapsed', () => {
    it('m:ss under an hour, h:mm:ss from an hour', () => {
        expect(formatElapsed(724_000)).toBe('12:04');
        expect(formatElapsed(3_723_000)).toBe('1:02:03');
        expect(formatElapsed(0)).toBe('0:00');
        expect(formatElapsed(59_999)).toBe('0:59');
    });
});
