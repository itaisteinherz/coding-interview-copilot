import type {Settings} from '../settings.js';

export type CheckboxSetting = 'autoAnalyze' | 'highlightInEditor' | 'recordHistory';

/**
Shows a boolean setting and saves every change. The service worker reacts to the stored change
(auto-analyze timers, highlights in open pads). A failed save puts the box back to the stored value.
*/
export function bindSettingCheckbox(
    input: HTMLInputElement,
    key: CheckboxSetting,
    current: Settings,
    save: (p: Partial<Settings>) => Promise<void>,
): void {
    input.checked = current[key];
    input.addEventListener('change', () => {
        const {checked} = input;
        save({[key]: checked}).catch(() => {
            input.checked = !checked;
        });
    });
}
