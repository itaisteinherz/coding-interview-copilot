import type {Settings} from '../settings.js';
import type {PanelToWorker} from '../shared/types.js';

export type ToggleDeps = {
    auto: HTMLInputElement;
    highlight: HTMLInputElement;
    load: () => Promise<Settings>;
    /**
    False when the message could not be sent (panel not connected to the worker).
    */
    send: (m: PanelToWorker) => boolean;
    onSettingsChanged: (cb: () => void) => void;
};

/**
 Keeps the Auto-analyze and Highlight-in-editor boxes truthful: they always show the stored
 settings. A change is sent to the worker (which saves it); the stored-settings change then
 confirms it. A change made while the panel is disconnected is not queued: the box snaps back
 to the stored value, so it never shows a state that is not in effect.
 */
export async function bindToggles(d: ToggleDeps): Promise<void> {
    const refresh = async () => {
        try {
            const s = await d.load();
            d.auto.checked = s.autoAnalyze;
            d.highlight.checked = s.highlightInEditor;
        } catch {
            // Storage unavailable (extension reloading): leave the boxes as they are
        }
    };

    d.auto.addEventListener('change', () => {
        if (!d.send({kind: 'set-auto', enabled: d.auto.checked})) {
            void refresh();
        }
    });
    d.highlight.addEventListener('change', () => {
        if (!d.send({kind: 'set-highlights', enabled: d.highlight.checked})) {
            void refresh();
        }
    });
    d.onSettingsChanged(() => {
        void refresh();
    });
    await refresh();
}
