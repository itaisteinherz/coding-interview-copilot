import {getSettings} from '../settings.js';
import type {PanelState} from '../shared/types.js';
import {renderAsk} from './ask.js';
import {PanelConnection, pinnedTabId} from './connection.js';
import {
    renderHeader,
    renderStepper,
    syncAnalyze,
    tickElapsed,
} from './header.js';
import {HoverSender} from './hover.js';
import {announcement, render} from './render.js';
import {renderSetup, syncProblem, type PanelSettings} from './setup.js';
import {initTabs, renderBadges} from './tabs.js';

const $ = <T extends HTMLElement>(id: string) => document.querySelector<T>(`#${id}`)!;
const header = {
    score: $('score'), spark: $('spark'), status: $('status'), scoreLink: $('scoreLink'),
};
const analyzeButton = $<HTMLButtonElement>('analyze');
const problem = $<HTMLTextAreaElement>('problem');
const problemField = $('problemField');
const result = $('result');
const ask = $('ask');
const setup = $('setup');
const live = $('live');
const stepper = $('progress');
const badges = {review: $('badge-review'), ask: $('badge-ask'), setup: $('badge-setup')};

const pinned = pinnedTabId(location.search);

const NO_PAD: PanelState = {
    status: 'no-pad', snapshot: null, review: null, error: null, stale: false, problem: '', progress: null, totalUsage: null, timeline: [], changes: null, asked: [], padUrl: null,
};

let latest: PanelState = NO_PAD;
let settings: PanelSettings | null = null;
let ticker: ReturnType<typeof setInterval> | undefined;

const analyze = () => {
    conn.send({kind: 'analyze'});
};

const openOptions = () => {
    void chrome.runtime.openOptionsPage();
};

/**
The History page, on this pad's newest session when the pad is known.
*/
const openHistory = () => {
    const query = latest.padUrl === null ? '' : `?pad=${encodeURIComponent(latest.padUrl)}`;
    void chrome.tabs.create({url: chrome.runtime.getURL(`history.html${query}`)});
};

let storage: Storage | undefined;
try {
    storage = localStorage;
} catch {
    // Blocked site data: the selected tab is not remembered
}

const tabs = initTabs($('tabs'), {storage, key: `cic.panel.tab${pinned === undefined ? '' : `.${pinned}`}`});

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

    renderHeader(header, state);
    renderStepper(stepper, state);
    syncAnalyze(analyzeButton, state);
    renderBadges(badges, state);
    render(result, state, {
        ...jump,
        onAnalyze: analyze,
        onOpenOptions: openOptions,
        onOpenHistory: openHistory,
        onShowAsk() {
            tabs.select('ask', {focus: true});
        },
    });
    renderAsk(ask, state, {
        jump,
        onAsk(question, isAsked) {
            conn.send({kind: 'ask', question, asked: isAsked});
        },
    });
    renderSetup(setup, state, {settings, onOpenHistory: openHistory, onOpenOptions: openOptions});
    syncProblem(problemField, problem, state);
    const said = announcement(state);
    if (live.textContent !== said) {
        live.textContent = said;
    }

    if (state.status === 'analyzing') {
        // Ticks touch only the header's elapsed seconds; full renders happen on state pushes.
        ticker ??= setInterval(() => {
            tickElapsed(header.status, latest, Date.now());
        }, 1000);
    } else if (ticker !== undefined) {
        clearInterval(ticker);
        ticker = undefined;
    }
}

async function loadSettings(): Promise<void> {
    try {
        const s = await getSettings();
        settings = {autoAnalyze: s.autoAnalyze, highlightInEditor: s.highlightInEditor};
    } catch {
        settings = null;
    }

    renderSetup(setup, latest, {settings, onOpenHistory: openHistory, onOpenOptions: openOptions});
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

analyzeButton.addEventListener('click', analyze);
problem.addEventListener('input', () => {
    conn.setProblem(problem.value);
});
$('options').addEventListener('click', openOptions);
$('history').addEventListener('click', openHistory);
header.scoreLink.addEventListener('click', openHistory);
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
