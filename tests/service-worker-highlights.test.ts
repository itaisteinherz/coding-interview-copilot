import {
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import {createBackground} from '../src/background/service-worker.js';
import type {Settings} from '../src/settings.js';
import type {Review, Snapshot, WorkerToTab} from '../src/shared/types.js';
import {fakePort, flush} from './helpers/fixtures.js';
import {
    createSwHarness,
    swReview,
    swSnap,
    type ReviewCodeFn,
} from './helpers/service-worker.js';

const withIssues = (v: number): Review => swReview(v, {
    reviewedCode: 'code',
    reviewedAt: 42,
    issues: [
        {
            line: 2, endLine: 3, severity: 'error', category: 'bug', message: 'm',
        },
        {
            line: null, endLine: null, severity: 'info', category: 'style', message: 'n',
        },
    ],
});
const items = [{
    start: 2, end: 3, severity: 'error', category: 'bug', message: 'm',
}];

const okReview: ReviewCodeFn = async (s: Snapshot) => withIssues(s.versionId);

async function analyzeTab(reviewCode: ReviewCodeFn = okReview, settings: Partial<Settings> = {}) {
    const h = createSwHarness({settings, reviewCode});
    await h.bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 5);
    const p = await h.subscribe(5);
    return {...h, p};
}

describe('highlights and reveal', () => {
    it('sends highlights after a successful analysis', async () => {
        const t = await analyzeTab();
        t.sendToTab.mockClear();
        t.p.send({kind: 'analyze'});
        await flush();
        expect(t.sendToTab).toHaveBeenCalledWith(5, {
            kind: 'highlights', reviewedCode: 'code', reviewedAt: 42, items,
        });
    });

    it('resends on hello and on subscribe', async () => {
        const t = await analyzeTab();
        t.p.send({kind: 'analyze'});
        await flush();
        t.sendToTab.mockClear();
        await t.bg.onRelayMessage({kind: 'hello'}, 5);
        expect(t.sendToTab.mock.calls).toEqual([[5, {
            kind: 'highlights', reviewedCode: 'code', reviewedAt: 42, items,
        }]]);
        t.sendToTab.mockClear();
        await t.subscribe(5);
        expect(t.sendToTab.mock.calls).toEqual([[5, {
            kind: 'highlights', reviewedCode: 'code', reviewedAt: 42, items,
        }]]);
    });

    it('sends empty items when highlightInEditor is false', async () => {
        const t = await analyzeTab(okReview, {highlightInEditor: false});
        t.p.send({kind: 'analyze'});
        await flush();
        expect(t.sendToTab).toHaveBeenLastCalledWith(5, {
            kind: 'highlights', reviewedCode: 'code', reviewedAt: 42, items: [],
        });
    });

    it('turning highlights off in the settings sends to every tab; unrelated changes send nothing', async () => {
        const t = await analyzeTab();
        await t.bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1)}, 6);
        t.p.send({kind: 'analyze'});
        await flush();
        t.sendToTab.mockClear();
        await t.change({model: 'other', reasoningEffort: 'high'});
        expect(t.sendToTab).not.toHaveBeenCalled();
        await t.change({highlightInEditor: false});
        const targets = t.sendToTab.mock.calls.map(c => c[0]).sort((a, b) => a - b);
        expect(targets).toEqual([5, 6]);
        for (const c of t.sendToTab.mock.calls) {
            expect(c[1]).toMatchObject({kind: 'highlights', items: []});
        }
    });

    it('a highlights change also reaches open pad tabs the worker does not know (after a restart)', async () => {
        const persisted = {
            snapshot: swSnap(1), noEditor: false, review: withIssues(1), error: null,
        };
        const tabs = new Map<number, unknown>([[11, persisted]]);
        const h = createSwHarness({
            tabs,
            persistTabs: true,
            async sendToTab(tabId: number, _m: WorkerToTab) {
                if (tabId === 12) {
                    throw new Error('Could not establish connection. Receiving end does not exist.');
                }
            },
            queryPadTabs: async () => [5, 11, 12],
        });
        await h.subscribe(5);
        h.sendToTab.mockClear();
        h.cfg.highlightInEditor = false;
        await h.bg.onSettingsChanged({...h.cfg, highlightInEditor: true}, {...h.cfg});
        const byTab = new Map(h.sendToTab.mock.calls.map(([id, m]) => [id, m]));
        expect([...byTab.keys()].sort((a, b) => a - b)).toEqual([5, 11, 12]);
        expect(h.sendToTab).toHaveBeenCalledTimes(3);
        expect(byTab.get(11)).toEqual({
            kind: 'highlights', reviewedCode: 'code', reviewedAt: 42, items: [],
        });
        h.sendToTab.mockClear();
        h.cfg.highlightInEditor = true;
        await h.bg.onSettingsChanged({...h.cfg, highlightInEditor: false}, {...h.cfg});
        expect(h.sendToTab).toHaveBeenCalledWith(11, {
            kind: 'highlights', reviewedCode: 'code', reviewedAt: 42, items,
        });
    });

    it('a highlights change still reaches known tabs when querying open tabs fails', async () => {
        const t = await analyzeTab();
        const bg = createBackground({
            store: t.store,
            getSettings: async () => t.cfg,
            reviewCode: vi.fn(),
            sendToTab: t.sendToTab,
            async queryPadTabs() {
                throw new Error('no tabs permission');
            },
        });
        const p = fakePort();
        bg.onPanelConnect(p.port);
        p.send({kind: 'subscribe', tabId: 5});
        await flush();
        t.sendToTab.mockClear();
        await bg.onSettingsChanged({highlightInEditor: true}, {highlightInEditor: false});
        expect(t.sendToTab.mock.calls.map(c => c[0])).toEqual([5]);
    });

    it('a first settings save (no old value) is compared against the defaults', async () => {
        const t = await analyzeTab();
        t.sendToTab.mockClear();
        t.cfg.highlightInEditor = false;
        await t.bg.onSettingsChanged(undefined, {...t.cfg});
        expect(t.sendToTab).toHaveBeenCalledWith(5, expect.objectContaining({kind: 'highlights', items: []}));
        t.sendToTab.mockClear();
        await t.bg.onSettingsChanged(undefined, {highlightInEditor: true});
        expect(t.sendToTab).not.toHaveBeenCalled();
    });

    it('forwards reveal to the subscribed tab, tagged with the review the worker holds', async () => {
        const t = await analyzeTab();
        t.p.send({kind: 'analyze'});
        await flush();
        t.sendToTab.mockClear();
        t.p.send({kind: 'reveal', start: 4, end: 6});
        await flush();
        expect(t.sendToTab.mock.calls).toEqual([[5, {
            kind: 'reveal', reviewedAt: 42, start: 4, end: 6,
        }]]);
    });

    it('sends no reveal without a review', async () => {
        const t = await analyzeTab();
        t.sendToTab.mockClear();
        t.p.send({kind: 'reveal', start: 4, end: 6});
        await flush();
        expect(t.sendToTab).not.toHaveBeenCalled();
    });

    it('an error result sends nothing new; sendToTab failures are swallowed', async () => {
        const t = await analyzeTab(async () => ({kind: 'network' as const, message: 'x'}));
        t.sendToTab.mockClear();
        t.p.send({kind: 'analyze'});
        await flush();
        expect(t.sendToTab).not.toHaveBeenCalled();
        t.sendToTab.mockRejectedValue(new Error('no relay'));
        await t.bg.onRelayMessage({kind: 'hello'}, 5);
    });
});

describe('hover forwarding', () => {
    const reviewed = async (settings: Partial<Settings> = {}) => {
        const t = await analyzeTab(okReview, settings);
        t.p.send({kind: 'analyze'});
        await flush();
        t.sendToTab.mockClear();
        return t;
    };

    it('forwards hover and its clear to the subscribed tab, tagged with the review', async () => {
        const t = await reviewed();
        t.p.send({kind: 'hover', start: 4, end: 6});
        await flush();
        t.p.send({kind: 'hover', start: null});
        await flush();
        expect(t.sendToTab.mock.calls).toEqual([
            [5, {
                kind: 'hover', reviewedAt: 42, start: 4, end: 6,
            }],
            [5, {kind: 'hover', reviewedAt: 42, start: null}],
        ]);
    });

    it('sends no hover when highlighting in the editor is off', async () => {
        const t = await reviewed({highlightInEditor: false});
        t.p.send({kind: 'hover', start: 4, end: 6});
        await flush();
        expect(t.sendToTab).not.toHaveBeenCalled();
    });

    it('sends no hover without a review', async () => {
        const t = await analyzeTab();
        t.sendToTab.mockClear();
        t.p.send({kind: 'hover', start: 4, end: 6});
        await flush();
        expect(t.sendToTab).not.toHaveBeenCalled();
    });

    it('a clear sent right after a hover always wins (no stale highlight)', async () => {
        const t = await reviewed();
        t.p.send({kind: 'hover', start: 4, end: 6});
        t.p.send({kind: 'hover', start: null});
        await flush();
        expect(t.sendToTab.mock.calls.at(-1)).toEqual([5, {kind: 'hover', reviewedAt: 42, start: null}]);
    });

    it('clears the hover when the panel disconnects', async () => {
        const t = await reviewed();
        t.p.send({kind: 'hover', start: 4, end: 6});
        await flush();
        t.sendToTab.mockClear();
        t.p.disconnect();
        await flush();
        expect(t.sendToTab.mock.calls).toEqual([[5, {kind: 'hover', reviewedAt: 42, start: null}]]);
    });

    it('a panel that never hovered sends no clear on disconnect', async () => {
        const t = await reviewed();
        t.p.disconnect();
        await flush();
        expect(t.sendToTab).not.toHaveBeenCalled();
    });

    it('clears the hover on the old tab when the panel switches tabs', async () => {
        const t = await reviewed();
        t.p.send({kind: 'hover', start: 4, end: 6});
        await flush();
        t.sendToTab.mockClear();
        t.p.send({kind: 'subscribe', tabId: 9});
        await flush();
        expect(t.sendToTab).toHaveBeenCalledWith(5, {kind: 'hover', reviewedAt: 42, start: null});
    });
});
