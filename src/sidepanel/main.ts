import {getSettings} from '../settings.js';
import type {PanelState} from '../shared/types.js';
import {PanelConnection, pinnedTabId} from './connection.js';
import {render, syncControls, tickElapsed} from './render.js';
import {bindToggles} from './toggles.js';

const $ = <T extends HTMLElement>(id: string) => document.querySelector<T>(`#${id}`)!;
const controls = {analyze: $<HTMLButtonElement>('analyze'), problem: $<HTMLTextAreaElement>('problem')};
const auto = $<HTMLInputElement>('auto');
const highlight = $<HTMLInputElement>('highlight');
const result = $('result');

const pinned = pinnedTabId(location.search);

const NO_PAD: PanelState = {
    status: 'no-pad', snapshot: null, review: null, error: null, stale: false, problem: '', progress: null, totalUsage: null,
};

let latest: PanelState = NO_PAD;
let ticker: ReturnType<typeof setInterval> | undefined;

const renderOptions = () => ({
    onReveal(start: number, end: number) {
        conn.send({kind: 'reveal', start, end});
    },
});

function show(state: PanelState): void {
    latest = state;
    render(result, state, renderOptions());
    syncControls(controls, state);
    if (state.status === 'analyzing') {
        // Ticks touch only the elapsed text; full renders happen on state pushes.
        ticker ??= setInterval(() => {
            tickElapsed(result, latest);
        }, 1000);
    } else if (ticker !== undefined) {
        clearInterval(ticker);
        ticker = undefined;
    }
}

const conn = new PanelConnection({
    async queryActiveTab() {
        if (pinned !== undefined) {
            return pinned;
        }

        const tabs = await chrome.tabs.query({active: true, currentWindow: true});
        return tabs[0]?.id;
    },
    connectPort: () => chrome.runtime.connect({name: 'panel'}),
    onState: show,
    onNoTab() {
        show(NO_PAD);
    },
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout(id) {
        clearTimeout(id as ReturnType<typeof setTimeout>);
    },
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval(id) {
        clearInterval(id as ReturnType<typeof setInterval>);
    },
});

controls.analyze.addEventListener('click', () => {
    conn.send({kind: 'analyze'});
});
controls.problem.addEventListener('input', () => {
    conn.setProblem(controls.problem.value);
});

if (pinned === undefined) {
    chrome.tabs.onActivated.addListener(info => {
        void chrome.windows.getCurrent().then(w => {
            if (w.id === info.windowId) {
                void conn.connect();
            }
        });
    });
    chrome.tabs.onUpdated.addListener((tabId, change) => {
        if (change.status !== 'complete') {
            return;
        }

        void chrome.tabs.query({active: true, currentWindow: true}).then(([t]) => {
            if (t?.id === tabId) {
                void conn.connect();
            }
        });
    });
}

void bindToggles({
    auto,
    highlight,
    load: getSettings,
    send: m => conn.send(m),
    onSettingsChanged(cb) {
        chrome.storage.onChanged.addListener((changes, area) => {
            if (area === 'local' && 'settings' in changes) {
                cb();
            }
        });
    },
});
void conn.connect();
