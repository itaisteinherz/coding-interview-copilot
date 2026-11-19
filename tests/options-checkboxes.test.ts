import {describe, expect, it} from 'vitest';
import {bindSettingCheckbox} from '../src/options/checkboxes.js';
import {DEFAULT_SETTINGS, type Settings} from '../src/settings.js';

const tick = () => new Promise(r => {
    setTimeout(r, 0);
});

function box() {
    const input = document.createElement('input');
    input.type = 'checkbox';
    return input;
}

function toggle(input: HTMLInputElement) {
    input.checked = !input.checked;
    input.dispatchEvent(new Event('change'));
}

describe('options checkboxes', () => {
    it('shows the stored value and saves each change under its key', async () => {
        const saved: Array<Partial<Settings>> = [];
        const save = async (p: Partial<Settings>) => {
            saved.push(p);
        };

        const auto = box();
        const highlight = box();
        bindSettingCheckbox(auto, 'autoAnalyze', {...DEFAULT_SETTINGS, autoAnalyze: true}, save);
        bindSettingCheckbox(highlight, 'highlightInEditor', {...DEFAULT_SETTINGS, highlightInEditor: false}, save);
        expect([auto.checked, highlight.checked]).toEqual([true, false]);
        toggle(auto);
        toggle(highlight);
        await tick();
        expect(saved).toEqual([{autoAnalyze: false}, {highlightInEditor: true}]);
    });

    it('binds "Record code history", on by default', async () => {
        expect(DEFAULT_SETTINGS.recordHistory).toBe(true);
        const saved: Array<Partial<Settings>> = [];
        const input = box();
        bindSettingCheckbox(input, 'recordHistory', DEFAULT_SETTINGS, async p => {
            saved.push(p);
        });
        expect(input.checked).toBe(true);
        toggle(input);
        await tick();
        expect(saved).toEqual([{recordHistory: false}]);
    });

    it('the options page has the checkbox with its privacy note and a link to the History page', async () => {
        const {readFileSync} = await import('node:fs');
        const html = readFileSync('static/options.html', 'utf8');
        expect(html).toContain('id="recordHistory"');
        expect(html).toContain('Stored only in this browser; deleted after 30 days.');
        expect(html).toContain('href="history.html"');
    });

    it('snaps back when the save fails, so the box never shows a value that is not stored', async () => {
        const input = box();
        bindSettingCheckbox(input, 'highlightInEditor', {...DEFAULT_SETTINGS, highlightInEditor: true}, async () => {
            throw new Error('storage');
        });
        toggle(input);
        expect(input.checked).toBe(false);
        await tick();
        expect(input.checked).toBe(true);
    });
});
