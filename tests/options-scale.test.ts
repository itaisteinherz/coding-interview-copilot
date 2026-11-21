import {readFileSync} from 'node:fs';
import {
    beforeEach,
    describe,
    expect,
    it,
} from 'vitest';
import {bindScoreScale} from '../src/options/scale.js';
import {DEFAULT_SETTINGS, type Settings} from '../src/settings.js';

const tick = () => new Promise(r => {
    setTimeout(r, 0);
});

let saved: Array<Partial<Settings>>;
const save = async (p: Partial<Settings>) => {
    saved.push(p);
};

/**
The score-range part of the options page, as static/options.html has it.
*/
function mountRange() {
    const html = readFileSync('static/options.html', 'utf8');
    const start = html.indexOf('<fieldset id="scoreRange"');
    const end = html.indexOf('</fieldset>', start) + '</fieldset>'.length;
    document.body.innerHTML = html.slice(start, end);
    const $ = (id: string) => document.querySelector<HTMLInputElement>(`#${id}`)!;
    return {min: $('scoreMin'), max: $('scoreMax'), message: document.querySelector<HTMLElement>('#scoreMsg')!};
}

function type(input: HTMLInputElement, value: string) {
    input.value = value;
    input.dispatchEvent(new Event('change'));
}

beforeEach(() => {
    saved = [];
});

describe('options score range', () => {
    it('has a lowest and a highest whole-number field, each with an accessible name, under a "Score range" legend', () => {
        const {min, max} = mountRange();
        expect(document.querySelector('#scoreRange legend')!.textContent).toBe('Score range');
        for (const [input, name] of [[min, 'Lowest score'], [max, 'Highest score']] as const) {
            expect(input.getAttribute('aria-label')).toBe(name);
            expect(input.type).toBe('number');
            expect([input.min, input.max, input.step]).toEqual(['0', '100', '1']);
        }
    });

    it('shows the stored range, 1-5 by default', () => {
        const fields = mountRange();
        bindScoreScale(fields, DEFAULT_SETTINGS, save);
        expect([fields.min.value, fields.max.value]).toEqual(['1', '5']);
        const other = mountRange();
        bindScoreScale(other, {...DEFAULT_SETTINGS, scoreScale: {min: 0, max: 100}}, save);
        expect([other.min.value, other.max.value]).toEqual(['0', '100']);
    });

    it('saves a valid range as scoreScale', async () => {
        const fields = mountRange();
        bindScoreScale(fields, DEFAULT_SETTINGS, save);
        type(fields.max, '100');
        await tick();
        type(fields.min, '0');
        await tick();
        expect(saved).toEqual([{scoreScale: {min: 1, max: 100}}, {scoreScale: {min: 0, max: 100}}]);
        expect(fields.message.textContent).toBe('');
    });

    it('shows an invalid range\'s error inline, marks the field and saves nothing until it is fixed', async () => {
        const fields = mountRange();
        bindScoreScale(fields, DEFAULT_SETTINGS, save);
        type(fields.max, '2');
        expect(fields.message.textContent).toBe('The range must span at least 2 points.');
        expect(fields.message.className).toBe('msg error');
        expect([fields.min.getAttribute('aria-invalid'), fields.max.getAttribute('aria-invalid')]).toEqual(['true', 'true']);
        expect(fields.min.getAttribute('aria-describedby')).toBe('scoreMsg');
        type(fields.max, '101');
        expect(fields.message.textContent).toBe('The highest score must be 100 or less.');
        type(fields.max, '7.5');
        expect(fields.message.textContent).toBe('Scores must be whole numbers.');
        type(fields.max, '');
        expect(fields.message.textContent).toBe('Scores must be whole numbers.');
        type(fields.min, '-1');
        expect(fields.message.textContent).toBe('Scores must be whole numbers.');
        type(fields.max, '10');
        expect(fields.message.textContent).toBe('The lowest score must be 0 or more.');
        await tick();
        expect(saved).toEqual([]);
        type(fields.min, '0');
        await tick();
        expect(fields.message.textContent).toBe('');
        expect(fields.min.hasAttribute('aria-invalid')).toBe(false);
        expect(saved).toEqual([{scoreScale: {min: 0, max: 10}}]);
    });
});
