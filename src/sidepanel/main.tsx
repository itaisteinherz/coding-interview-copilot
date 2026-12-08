import {render} from 'preact';
import {PACKS_KEY, getPacks} from '../packs.js';
import {SETTINGS_KEY, getSettings} from '../settings.js';
import type {Pack} from '../shared/pack.js';
import type {PanelState} from '../shared/types.js';
import {isTabPanelMode, PanelConnection, pinnedTabId} from './connection.js';
import {HoverSender} from './hover.js';
import {Panel, type PanelActions} from './panel.js';
import type {PanelSettings} from './setup.js';
import type {Jump} from './ui.js';

const app = document.querySelector('#app')!;
const pinned = pinnedTabId(location.search);
const isTabPanel = isTabPanelMode(location.search);
const tabKey = pinned === undefined || isTabPanel ? 'cic.panel.tab' : `cic.panel.tab.${pinned}`;

const NO_PAD: PanelState = {
    status: 'no-pad', snapshot: null, review: null, error: null, stale: false, problem: '', progress: null, totalUsage: null, timeline: [], changes: null, asked: [], padUrl: null, pack: null,
    clockStartedAt: null,
};

let latest: PanelState = NO_PAD;
let settings: PanelSettings | null = null;
let packs: Pack[] = [];

const actions: PanelActions = {
    analyze() {
        conn.flushProblem();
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
    setPack(packId) {
        if (packId === null) {
            conn.flushProblem();
        } else {
            conn.cancelProblem();
        }

        conn.send({kind: 'set-pack', packId});
    },
    ask(question, isAsked) {
        conn.send({kind: 'ask', question, asked: isAsked});
    },
};

const timers = {
    setTimeout: (fn: () => void, ms: number): unknown => setTimeout(fn, ms),
    clearTimeout(id: unknown) {
        clearTimeout(id as ReturnType<typeof setTimeout>);
    },
};

// Highlights the hovered/focused row's lines in the editor; the worker clears it if this panel goes away.
const hover = new HoverSender(lines => {
    conn.send(lines ? {kind: 'hover', start: lines.start, end: lines.end} : {kind: 'hover', start: null});
}, timers);
let shownReview: number | null = null;

const jump: Jump = {
    onReveal(start, end) {
        conn.send({kind: 'reveal', start, end});
    },
    onHover(source, lines) {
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

    render(<Panel state={state} settings={settings} packs={packs} jump={jump} actions={actions} tabKey={tabKey}/>, app);
}

async function loadSettings(): Promise<void> {
    try {
        const s = await getSettings();
        settings = {autoAnalyze: s.autoAnalyze, highlightInEditor: s.highlightInEditor, scoreScale: s.scoreScale};
    } catch {
        settings = null;
    }

    show(latest);
}

async function loadPacks(): Promise<void> {
    try {
        packs = await getPacks();
    } catch {
        packs = [];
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
    ...timers,
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval(id) {
        clearInterval(id as ReturnType<typeof setInterval>);
    },
});

chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && Object.hasOwn(changes, SETTINGS_KEY)) {
        void loadSettings();
    }

    if (area === 'local' && Object.hasOwn(changes, PACKS_KEY)) {
        void loadPacks();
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

if (isTabPanel) {
    // Pause auto-analyze if Chrome keeps a hidden tab-specific side panel alive while another tab is active.
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            conn.disconnect();
        } else {
            void conn.connect();
        }
    });
}

show(NO_PAD);
void loadSettings();
void loadPacks();
if (!isTabPanel || document.visibilityState !== 'hidden') {
    void conn.connect();
}
