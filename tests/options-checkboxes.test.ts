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
