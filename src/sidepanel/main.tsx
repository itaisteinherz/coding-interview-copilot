import {render} from 'preact';
import {getSettings} from '../settings.js';
import type {PanelState} from '../shared/types.js';
import {PanelConnection, pinnedTabId} from './connection.js';
import {HoverSender} from './hover.js';
import {Panel, type PanelActions} from './panel.js';
import type {PanelSettings} from './setup.js';

const app = document.querySelector('#app')!;
const pinned = pinnedTabId(location.search);
const tabKey = `cic.panel.tab${pinned === undefined ? '' : `.${pinned}`}`;

const NO_PAD: PanelState = {
    status: 'no-pad', snapshot: null, review: null, error: null, stale: false, problem: '', progress: null, totalUsage: null, timeline: [], changes: null, asked: [], padUrl: null,
};

let latest: PanelState = NO_PAD;
let settings: PanelSettings | null = null;

const actions: PanelActions = {
    analyze() {
        conn.send({kind: 'analyze'});
    },
    openOptions() {
        void chrome.runtime.openOptionsPage();
    },
    // The History page, on this pad's newest session when the pad is known.
    openHistory() {
        const query = latest.padUrl === null ? '' : `?pad=${encodeURIComponent(latest.padUrl)}`;
        void chrome.tabs.create({url: chrome.runtime.getURL(`history.html${query}`)});
    },
    setProblem(text) {
        conn.setProblem(text);
    },
    ask(question, isAsked) {
        conn.send({kind: 'ask', question, asked: isAsked});
    },
};

// Highlights the hovered/focused row's lines in the editor; the worker clears it if this panel goes away.
const hover = new HoverSender(lines => {
    conn.send(lines ? {kind: 'hover', start: lines.start, end: lines.end} : {kind: 'hover', start: null});
}, {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout(id) {
        clearTimeout(id as ReturnType<typeof setTimeout>);
    },
});
let shownReview: number | null = null;

const jump = {
    onReveal(start: number, end: number) {
        conn.send({kind: 'reveal', start, end});
    },
    onHover(source: 'pointer' | 'focus', lines: {start: number; end: number} | null) {
        hover.set(source, lines);
    },
};

function show(state: PanelState): void {
    latest = state;
    // Another review (or none): its rows are gone, so is any row the pointer was over.
    const reviewedAt = state.review?.reviewedAt ?? null;
    if (reviewedAt !== shownReview) {
        shownReview = reviewedAt;
        hover.reset();
    }

    render(<Panel state={state} settings={settings} jump={jump} actions={actions} tabKey={tabKey}/>, app);
}

async function loadSettings(): Promise<void> {
    try {
        const s = await getSettings();
        settings = {autoAnalyze: s.autoAnalyze, highlightInEditor: s.highlightInEditor};
    } catch {
        settings = null;
    }

    show(latest);
}

const conn = new PanelConnection({
    async queryActiveTab() {
        if (pinned !== undefined) {
            return pinned;
        }

        const found = await chrome.tabs.query({active: true, currentWindow: true});
        return found[0]?.id;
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

chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && 'settings' in changes) {
        void loadSettings();
    }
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

show(NO_PAD);
void loadSettings();
void conn.connect();
