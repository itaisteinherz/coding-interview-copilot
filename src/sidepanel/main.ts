import type {PanelState} from '../shared/types.js';
import {PanelConnection, pinnedTabId} from './connection.js';
import {HoverSender} from './hover.js';
import {
    announcement,
    render,
    renderStepper,
    syncControls,
    tickElapsed,
} from './render.js';

const $ = <T extends HTMLElement>(id: string) => document.querySelector<T>(`#${id}`)!;
const controls = {
    analyze: $<HTMLButtonElement>('analyze'),
    problem: $<HTMLTextAreaElement>('problem'),
    problemBox: $<HTMLDetailsElement>('problemBox'),
    problemLabel: $('problemLabel'),
};
const result = $('result');
const live = $('live');
const stepper = $('progress');

const pinned = pinnedTabId(location.search);

const NO_PAD: PanelState = {
    status: 'no-pad', snapshot: null, review: null, error: null, stale: false, problem: '', progress: null, totalUsage: null, timeline: [], changes: null, asked: [], padUrl: null,
};

let latest: PanelState = NO_PAD;
let ticker: ReturnType<typeof setInterval> | undefined;

const analyze = () => {
    conn.send({kind: 'analyze'});
};

const openOptions = () => {
    void chrome.runtime.openOptionsPage();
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

const renderOptions = () => ({
    onReveal(start: number, end: number) {
        conn.send({kind: 'reveal', start, end});
    },
    onHover(source: 'pointer' | 'focus', lines: {start: number; end: number} | null) {
        hover.set(source, lines);
    },
    onAnalyze: analyze,
    onOpenOptions: openOptions,
});

function show(state: PanelState): void {
    latest = state;
    // Another review (or none): its rows are gone, so is any row the pointer was over.
    const reviewedAt = state.review?.reviewedAt ?? null;
    if (reviewedAt !== shownReview) {
        shownReview = reviewedAt;
        hover.reset();
    }

    render(result, state, renderOptions());
    renderStepper(stepper, state);
    syncControls(controls, state);
    const said = announcement(state);
    if (live.textContent !== said) {
        live.textContent = said;
    }

    if (state.status === 'analyzing') {
        // Ticks touch only the elapsed texts (stepper, Analyze button); full renders happen on state pushes.
        ticker ??= setInterval(() => {
            tickElapsed(stepper, latest, Date.now(), controls.analyze);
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

controls.analyze.addEventListener('click', analyze);
controls.problem.addEventListener('input', () => {
    conn.setProblem(controls.problem.value);
});
$('options').addEventListener('click', openOptions);
$('history').addEventListener('click', () => {
    void chrome.tabs.create({url: chrome.runtime.getURL('history.html')});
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

void conn.connect();
