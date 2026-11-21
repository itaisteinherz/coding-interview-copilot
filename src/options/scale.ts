import type {Settings} from '../settings.js';
import {parseScale} from '../shared/score.js';

export type ScaleFields = {min: HTMLInputElement; max: HTMLInputElement; message: HTMLElement};

/**
Shows the stored score range and saves it whenever both fields make a valid range; otherwise the error shows
under the fields, which are marked invalid, and nothing is saved.
*/
export function bindScoreScale(fields: ScaleFields, current: Settings, save: (p: Partial<Settings>) => Promise<void>): void {
    const {min, max, message} = fields;
    min.value = String(current.scoreScale.min);
    max.value = String(current.scoreScale.max);
    const read = (input: HTMLInputElement) => (input.value.trim() === '' ? NaN : Number(input.value));
    const onChange = () => {
        const scale = parseScale(read(min), read(max));
        const error = 'error' in scale ? scale.error : '';
        message.textContent = error;
        message.className = error === '' ? 'msg' : 'msg error';
        if ('error' in scale) {
            min.setAttribute('aria-invalid', 'true');
            max.setAttribute('aria-invalid', 'true');
            return;
        }

        min.removeAttribute('aria-invalid');
        max.removeAttribute('aria-invalid');
        void save({scoreScale: scale});
    };

    min.addEventListener('change', onChange);
    max.addEventListener('change', onChange);
}
