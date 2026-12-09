import {
    afterEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import type {Settings} from '../src/settings.js';
import type {Review, ReviewError, Snapshot} from '../src/shared/types.js';
import {fakePort, flush} from './helpers/fixtures.js';
import {
    createSwHarness,
    swReview,
    swSnap,
} from './helpers/service-worker.js';

describe('auto-analyze (after a 4 s pause, at most one start per 10 s, a 30 s cap while typing)', () => {
    type Rc = (s: Snapshot) => Promise<Review | ReviewError>;
    const reviewOf = (s: Snapshot): Review => swReview(s.versionId, {reviewedCode: s.code});

    // `isOpened`: a side panel was opened on tab 1 first (only then is a tab reviewed automatically).
    function clock(settings: Partial<Settings> = {}, impl: Rc = async s => reviewOf(s), isOpened = true) {
        vi.useFakeTimers({toFake: ['setTimeout', 'clearTimeout', 'Date']});
        vi.setSystemTime(0);
        const starts: Array<{at: number; code: string}> = [];
        let running = 0;
        let maxRunning = 0;
        const h = createSwHarness({
            settings: {autoAnalyze: true, ...settings},
            fakeTimers: false,
            async reviewCode(s) {
                starts.push({at: Date.now(), code: s.code});
                running++;
                maxRunning = Math.max(maxRunning, running);
                try {
                    return await impl(s);
                } finally {
                    running--;
                }
            },
        });

        const opened = isOpened ? h.subscribe(1) : Promise.resolve();
        const edit = async (v: number, text: string, tabId = 1) => {
            await opened;
            await h.bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(v, text)}, tabId);
        };

        const advance = async (ms: number) => {
            await vi.advanceTimersByTimeAsync(ms);
            await flush();
        };

        const change = async (patch: Partial<Settings>) => {
            await h.change(patch);
            await flush();
        };

        return {
            bg: h.bg,
            store: h.store,
            rc: h.rc,
            starts,
            edit,
            open: h.subscribe,
            advance,
            change,
            maxRunning: () => maxRunning,
        };
    }

    const slow = (ms: number): Rc => async s => new Promise(resolve => {
        setTimeout(() => {
            resolve(reviewOf(s));
        }, ms);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('typing without a 4 s pause still gets a review once a change has waited 30 s', async () => {
        const {starts, edit, advance} = clock();
        for (let i = 1; i <= 20; i++) { // A snapshot every 3 s, as the bridge posts them while the candidate types
            // eslint-disable-next-line no-await-in-loop -- each step happens at its own time, in order
            await edit(i, `x = ${i}`);
            // eslint-disable-next-line no-await-in-loop -- same
            await advance(3000);
        }

        // The first snapshot at once; then the change at 3 s is reviewed at 3 + 30 s, with the code of that moment.
        expect(starts).toEqual([{at: 0, code: 'x = 1'}, {at: 33_000, code: 'x = 11'}]);
    });

    it('the first snapshot of a tab (a pad just opened) starts a review right away', async () => {
        const {starts, edit} = clock();
        await edit(1, 'a');
        await flush();
        expect(starts).toEqual([{at: 0, code: 'a'}]);
    });

    it('a change is reviewed once the code has been unchanged for 4 s, at most every 10 s', async () => {
        const {starts, edit, advance} = clock();
        await edit(1, 'a'); // Start at 0
        await advance(1000);
        await edit(2, 'b'); // Settled at 5 s, but no sooner than 10 s after the last start
        await advance(8999);
        expect(starts).toHaveLength(1);
        await advance(1);
        expect(starts.at(-1)).toEqual({at: 10_000, code: 'b'});
        await advance(2000);
        await edit(3, 'c'); // At 12 s
        await advance(7000);
        await edit(4, 'd'); // At 19 s: the pause now ends at 23 s
        await advance(3999);
        expect(starts).toHaveLength(2);
        await advance(1);
        expect(starts.at(-1)).toEqual({at: 23_000, code: 'd'});
    });

    it('a burst of changes is reviewed once, after it stops, with the final code', async () => {
        const {
            starts, edit, advance, store,
        } = clock();
        for (let i = 0; i < 12; i++) { // A change every second, 0..11 s
            // eslint-disable-next-line no-await-in-loop -- each step happens at its own time, in order
            await edit(i + 1, `v${i}`);
            // eslint-disable-next-line no-await-in-loop -- same
            await advance(1000);
        }

        await advance(20_000);
        expect(starts).toEqual([{at: 0, code: 'v0'}, {at: 15_000, code: 'v11'}]); // 11 s + the 4 s pause
        expect(store.state(1, []).stale).toBe(false);
    });

    it('changes during an in-flight review start the next one after it, never two at once', async () => {
        const {
            starts, edit, advance, maxRunning,
        } = clock({}, slow(8000));
        await edit(1, 'a');
        await advance(1000);
        await edit(2, 'b');
        await advance(1000);
        await edit(3, 'c');
        await advance(6000); // The first finishes at 8 s; the next waits for the 10 s spacing
        expect(starts).toHaveLength(1);
        await advance(2000);
        expect(starts).toEqual([{at: 0, code: 'a'}, {at: 10_000, code: 'c'}]);
        await advance(30_000);
        expect(starts).toHaveLength(2);
        expect(maxRunning()).toBe(1);
    });

    it('code identical to the reviewed (or in-flight) code is skipped', async () => {
        const {
            starts, edit, advance, store,
        } = clock({}, slow(1000));
        await edit(1, 'a');
        await advance(500);
        await edit(2, 'a'); // New version, same text, while in flight
        await advance(10_000);
        await edit(3, 'a'); // And again after it finished
        await advance(10_000);
        expect(starts).toHaveLength(1);
        expect(store.state(1, []).stale).toBe(false);
    });

    it('an empty pad is not reviewed', async () => {
        const {starts, edit, advance} = clock();
        await edit(1, '  \n');
        await advance(10_000);
        expect(starts).toHaveLength(0);
    });

    it('auto off: changes start nothing and arm no timer', async () => {
        const {starts, edit, advance} = clock({autoAnalyze: false});
        await edit(1, 'a');
        await edit(2, 'b');
        expect(vi.getTimerCount()).toBe(0);
        await advance(30_000);
        expect(starts).toHaveLength(0);
    });

    it('a manual Analyze counts as a start for the spacing', async () => {
        const {
            starts, edit, open, advance,
        } = clock();
        await edit(1, 'a'); // Auto start at 0
        await advance(3000);
        await edit(2, 'b'); // Pending until 10 s
        const p = await open(1);
        p.send({kind: 'analyze'}); // Manual at 3 s reviews 'b' at once and cancels the pending start
        await advance(1000);
        await edit(3, 'c'); // At 4 s: next auto start no earlier than 3 + 10 = 13 s
        await advance(8999);
        expect(starts.map(s => s.at)).toEqual([0, 3000]);
        await advance(1);
        expect(starts).toEqual([{at: 0, code: 'a'}, {at: 3000, code: 'b'}, {at: 13_000, code: 'c'}]);
    });

    it('a failed auto review is not retried for the same code; the next change retries', async () => {
        const {starts, edit, advance} = clock({}, async () => ({kind: 'rate-limit', message: 'slow down'}));
        await edit(1, 'a');
        await advance(60_000);
        expect(starts).toHaveLength(1);
        await edit(2, 'a'); // Same text again: still backed off
        await advance(10_000);
        expect(starts).toHaveLength(1);
        await edit(3, 'b');
        await advance(4000); // After the pause
        expect(starts.map(s => s.code)).toEqual(['a', 'b']);
        await advance(60_000);
        expect(starts).toHaveLength(2);
    });

    it('turning auto-analyze on reviews tabs whose code is not reviewed yet; turning it off cancels pending starts', async () => {
        const {
            starts, edit, open, advance, change,
        } = clock({autoAnalyze: false});
        await open(2);
        await edit(1, 'a', 1);
        await edit(1, 'b', 2);
        await change({autoAnalyze: true});
        expect(starts.map(s => s.code).sort()).toEqual(['a', 'b']);
        await edit(2, 'a2', 1); // Pending until 10 s
        await change({autoAnalyze: false});
        expect(vi.getTimerCount()).toBe(0);
        await advance(30_000);
        expect(starts).toHaveLength(2);
        // Unrelated changes and a repeated "off" start nothing
        await change({model: 'other'});
        await change({autoAnalyze: false});
        expect(starts).toHaveLength(2);
    });

    it('tab removal clears its pending start', async () => {
        const {
            bg, starts, edit, advance,
        } = clock();
        await edit(1, 'a');
        await edit(2, 'b');
        bg.onTabRemoved(1);
        await advance(30_000);
        expect(starts).toHaveLength(1);
    });

    it('a tab no panel was opened on is never reviewed automatically', async () => {
        const {starts, edit, advance} = clock({}, undefined, false);
        await edit(1, 'a');
        await edit(2, 'b');
        await advance(30_000);
        expect(starts).toHaveLength(0);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('reviews pause while no panel shows the tab, and resume with the latest code when one does', async () => {
        const {
            starts, edit, open, advance,
        } = clock({}, undefined, false);
        await edit(1, 'a');
        await advance(10_000);
        expect(starts).toHaveLength(0);
        const p = await open(1); // Arming reviews what the interviewer now sees
        expect(starts.map(s => s.code)).toEqual(['a']);
        await edit(2, 'b'); // Due at 20 s
        p.disconnect(); // Panel closed (or another tab shown): the pending review is cancelled
        await edit(3, 'c');
        await advance(60_000);
        expect(starts.map(s => s.code)).toEqual(['a']);
        await open(1); // Back on the tab: the latest code at once (the spacing has long passed)
        expect(starts.map(s => s.code)).toEqual(['a', 'c']);
    });

    it('switching the panel to another tab pauses the first tab\'s reviews', async () => {
        const {
            bg, starts, edit, advance,
        } = clock({}, undefined, false);
        const p = fakePort();
        bg.onPanelConnect(p.port);
        await edit(1, 'a', 1);
        await edit(1, 'x', 2);
        p.send({kind: 'subscribe', tabId: 1});
        await flush();
        expect(starts.map(s => s.code)).toEqual(['a']);
        await edit(2, 'b', 1); // Due at 10 s
        p.send({kind: 'subscribe', tabId: 2}); // The interviewer switched tabs
        await flush();
        await advance(60_000);
        expect(starts.map(s => s.code).sort()).toEqual(['a', 'x']); // Tab 2 reviewed, tab 1's change waits
        p.send({kind: 'subscribe', tabId: 1});
        await flush();
        expect(starts.map(s => s.code).sort()).toEqual(['a', 'b', 'x']);
    });

    it('a panel on a tab that is no pad does not arm it', async () => {
        const {
            store, starts, open, advance,
        } = clock({}, undefined, false);
        await open(5); // The panel follows the active tab, e.g. a mail tab with no editor
        expect(store.isArmed(5)).toBe(false);
        await advance(30_000);
        expect(starts).toHaveLength(0);
        expect(store.has(5)).toBe(false);
    });

    it('a tab that loads a pad while its panel is connected is armed and reviewed', async () => {
        const {
            store, starts, edit, open, advance,
        } = clock({}, undefined, false);
        await open(5);
        await edit(1, 'a', 5);
        expect(store.isArmed(5)).toBe(true);
        await advance(5000);
        expect(starts.map(s => s.code)).toEqual(['a']);
    });

    it('a pad tab a panel subscribes to is armed', async () => {
        const {
            store, starts, edit, open,
        } = clock({}, undefined, false);
        await edit(1, 'a', 6);
        expect(store.isArmed(6)).toBe(false);
        await open(6);
        expect(store.isArmed(6)).toBe(true);
        expect(starts.map(s => s.code)).toEqual(['a']);
    });

    it('the armed flag is cleared when the tab is removed, and kept across a pad change', async () => {
        const {
            bg, store, starts, edit, open, advance,
        } = clock();
        await open(1);
        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(1, 'a')}, 1, 'https://rustpad.io/#one');
        await bg.onRelayMessage({kind: 'snapshot', snapshot: swSnap(2, 'b')}, 1, 'https://rustpad.io/#two');
        expect(store.isArmed(1)).toBe(true);
        bg.onTabRemoved(1);
        expect(store.isArmed(1)).toBe(false);
        starts.length = 0;
        await edit(3, 'c', 1); // The panel was subscribed to the old tab record only
        await advance(30_000);
        expect(store.isArmed(1)).toBe(false);
    });

    it('turning auto-analyze on does not review tabs no panel was opened on', async () => {
        const {
            starts, edit, advance, change,
        } = clock({autoAnalyze: false}, undefined, false);
        await edit(1, 'a');
        await change({autoAnalyze: true});
        await advance(30_000);
        expect(starts).toHaveLength(0);
    });

    it('marks a review as automatic or manual while it runs', async () => {
        const {open, edit, advance} = clock({}, async s => reviewOf(s));
        const p = await open(1);
        await edit(1, 'a');
        await flush();
        await edit(2, 'b');
        const running = () => p.sent.find(m => m.state.progress)?.state.progress;
        p.sent.length = 0;
        await advance(10_000);
        expect(running()).toMatchObject({isAuto: true});
        p.sent.length = 0;
        p.send({kind: 'analyze'});
        await flush();
        expect(running()).toMatchObject({isAuto: false});
    });

    it('tells the panel whether the change will be reviewed automatically', async () => {
        let isFailing = false;
        const {
            open, edit, advance, change,
        } = clock({}, async s => isFailing ? {kind: 'network', message: 'x'} : reviewOf(s));
        const p = await open(1);
        await edit(1, 'a');
        await flush();
        expect(p.sent.at(-1)!.state).toMatchObject({stale: false, auto: 'on'});
        await edit(2, 'b'); // Pending until 10 s
        expect(p.sent.at(-1)!.state).toMatchObject({status: 'ready', stale: true, auto: 'on'});
        isFailing = true;
        await advance(10_000);
        expect(p.sent.at(-1)!.state).toMatchObject({status: 'error', stale: true, auto: 'backed-off'});
        await change({autoAnalyze: false});
        await edit(3, 'c');
        expect(p.sent.at(-1)!.state).toMatchObject({stale: true, auto: 'off'});
    });
});
