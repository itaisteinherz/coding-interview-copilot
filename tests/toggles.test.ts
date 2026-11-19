import {describe, expect, it} from 'vitest';
import {bindToggles} from '../src/sidepanel/toggles.js';
import {DEFAULT_SETTINGS, type Settings} from '../src/settings.js';
import type {PanelToWorker} from '../src/shared/types.js';

const tick = () => new Promise(r => {
    setTimeout(r, 0);
});

function setup(isConnected = true) {
    const auto = document.createElement('input');
    auto.type = 'checkbox';
    const highlight = document.createElement('input');
    highlight.type = 'checkbox';
    const stored: Settings = {...DEFAULT_SETTINGS, autoAnalyze: false, highlightInEditor: true};
    const sent: PanelToWorker[] = [];
    let changed: (() => void) | undefined;
    const state = {isConnected};
    const ready = bindToggles({
        auto,
        highlight,
        load: async () => ({...stored}),
        send(m) {
            if (!state.isConnected) {
                return false;
            }

            sent.push(m);
            return true;
        },
        onSettingsChanged(cb) {
            changed = cb;
        },
    });
    const toggle = (box: HTMLInputElement) => {
        box.checked = !box.checked;
        box.dispatchEvent(new Event('change'));
    };

    return {
        auto, highlight, stored, sent, state, ready, toggle, fireChanged: () => changed?.(),
    };
}

describe('panel toggles', () => {
    it('start from the stored settings', async () => {
        const t = setup();
        await t.ready;
        expect(t.auto.checked).toBe(false);
        expect(t.highlight.checked).toBe(true);
    });

    it('send the change when connected and keep the new value', async () => {
        const t = setup();
        await t.ready;
        t.toggle(t.highlight);
        t.toggle(t.auto);
        await tick();
        expect(t.sent).toEqual([{kind: 'set-highlights', enabled: false}, {kind: 'set-auto', enabled: true}]);
        expect(t.highlight.checked).toBe(false);
        expect(t.auto.checked).toBe(true);
    });

    it('snap back to the stored value when the change could not be sent', async () => {
        const t = setup(false);
        await t.ready;
        t.toggle(t.highlight);
        t.toggle(t.auto);
        await tick();
        expect(t.sent).toEqual([]);
        expect(t.highlight.checked).toBe(true);
        expect(t.auto.checked).toBe(false);
    });

    it('follow stored settings changed elsewhere (options page, another panel)', async () => {
        const t = setup();
        await t.ready;
        t.stored.highlightInEditor = false;
        t.stored.autoAnalyze = true;
        t.fireChanged();
        await tick();
        expect(t.highlight.checked).toBe(false);
        expect(t.auto.checked).toBe(true);
    });
});
