import {describe, expect, it} from 'vitest';
import {
    isTabPanelMode,
    PanelConnection,
    pinnedTabId,
    type PortLike,
} from '../src/sidepanel/connection.js';
import type {PanelState} from '../src/shared/types.js';

function setup() {
    const ports: Array<PortLike & {sent: unknown[]; live: boolean; fireDisconnect(): void; push(s: PanelState): void}> = [];
    const timers = new Map<number, {fn: () => void; ms: number}>();
    const intervals = new Map<number, {fn: () => void; ms: number}>();
    let nextTimer = 1;
    const queries: Array<{resolve: (id: number | undefined) => void}> = [];
    const states: PanelState[] = [];
    const conn = new PanelConnection({
        queryActiveTab: () => new Promise(resolve => {
            queries.push({resolve});
        }),
        connectPort() {
            const messageL: Array<(m: {kind: 'state'; state: PanelState}) => void> = [];
            const disL: Array<() => void> = [];
            const p = {
                sent: [] as unknown[],
                live: true,
                postMessage(m: unknown) {
                    this.sent.push(m);
                },
                disconnect() {
                    this.live = false;
                },
                onMessage: {
                    addListener(f: (typeof messageL)[number]) {
                        messageL.push(f);
                    },
                },
                onDisconnect: {
                    addListener(f: () => void) {
                        disL.push(f);
                    },
                },
                fireDisconnect() {
                    this.live = false;
                    for (const f of disL) {
                        f();
                    }
                },
                push(s: PanelState) {
                    for (const f of messageL) {
                        f({kind: 'state', state: s});
                    }
                },
            };
            ports.push(p);
            return p;
        },
        onState(s) {
            states.push(s);
        },
        onNoTab() {
            states.push({status: 'no-pad'} as PanelState);
        },
        setTimeout(fn, ms) {
            const id = nextTimer++;
            timers.set(id, {fn, ms});
            return id;
        },
        clearTimeout(id) {
            timers.delete(id as number);
        },
        setInterval(fn, ms) {
            const id = nextTimer++;
            intervals.set(id, {fn, ms});
            return id;
        },
        clearInterval(id) {
            intervals.delete(id as number);
        },
    });
    const fire = (ms?: number) => {
        for (const [id, t] of timers) {
            if (!(ms === undefined || t.ms === ms)) {
                continue;
            }

            timers.delete(id);
            t.fn();
        }
    };

    return {
        conn, ports, queries, timers, intervals, fire, states,
    };
}

const tick = () => new Promise(r => {
    setTimeout(r, 0);
});

describe('PanelConnection', () => {
    it('overlapping connects leave exactly one live port', async () => {
        const s = setup();
        const a = s.conn.connect();
        const b = s.conn.connect();
        s.queries[0].resolve(1);
        s.queries[1].resolve(2);
        await Promise.all([a, b]);
        expect(s.ports.filter(p => p.live)).toHaveLength(1);
        expect(s.ports.at(-1)!.sent).toEqual([{kind: 'subscribe', tabId: 2}]);
    });

    it('overlapping connects resolved in reverse order still keep the latest', async () => {
        const s = setup();
        const a = s.conn.connect();
        const b = s.conn.connect();
        s.queries[1].resolve(2);
        s.queries[0].resolve(1);
        await Promise.all([a, b]);
        const live = s.ports.filter(p => p.live);
        expect(live).toHaveLength(1);
        expect(live[0].sent).toEqual([{kind: 'subscribe', tabId: 2}]);
    });

    it('flushes a pending set-problem to the old tab\'s port on switch', async () => {
        const s = setup();
        const a = s.conn.connect();
        s.queries[0].resolve(1);
        await a;
        const old = s.ports[0];
        s.conn.setProblem('two sum');
        expect(old.sent).toHaveLength(1); // Only subscribe so far
        const b = s.conn.connect();
        expect(old.sent.at(-1)).toEqual({kind: 'set-problem', text: 'two sum'});
        expect(old.live).toBe(false);
        s.queries[1].resolve(2);
        await b;
        s.fire(500); // The cancelled debounce must not fire into the new port
        expect(s.ports[1].sent).toEqual([{kind: 'subscribe', tabId: 2}]);
    });

    it('sends set-problem after the 500 ms debounce, or flushes/cancels on demand', async () => {
        const s = setup();
        const a = s.conn.connect();
        s.queries[0].resolve(1);
        await a;
        s.conn.setProblem('x');
        s.conn.setProblem('xy');
        s.fire(500);
        expect(s.ports[0].sent.slice(1)).toEqual([{kind: 'set-problem', text: 'xy'}]);
        s.conn.setProblem('flushed');
        s.conn.flushProblem();
        expect(s.ports[0].sent.at(-1)).toEqual({kind: 'set-problem', text: 'flushed'});
        s.conn.setProblem('cancelled');
        s.conn.cancelProblem();
        s.fire(500);
        expect(s.ports[0].sent.at(-1)).toEqual({kind: 'set-problem', text: 'flushed'});
    });

    it('reconnects once after the port disconnects and re-subscribes', async () => {
        const s = setup();
        const a = s.conn.connect();
        s.queries[0].resolve(1);
        await a;
        s.ports[0].fireDisconnect();
        expect(s.queries).toHaveLength(1);
        s.fire(500);
        expect(s.queries).toHaveLength(2);
        s.queries[1].resolve(1);
        await tick();
        expect(s.ports).toHaveLength(2);
        expect(s.ports[1].sent).toEqual([{kind: 'subscribe', tabId: 1}]);
        expect(s.ports.filter(p => p.live)).toHaveLength(1);
    });

    it('pings every 20 s while a port is open (keeps the MV3 worker alive) and stops on disconnect/switch', async () => {
        const s = setup();
        const a = s.conn.connect();
        s.queries[0].resolve(1);
        await a;
        expect([...s.intervals.values()].map(i => i.ms)).toEqual([20_000]);
        [...s.intervals.values()][0].fn();
        expect(s.ports[0].sent.at(-1)).toEqual({kind: 'ping'});
        s.ports[0].fireDisconnect();
        expect(s.intervals.size).toBe(0);
        s.fire(500);
        s.queries[1].resolve(1);
        await tick();
        expect(s.intervals.size).toBe(1);
        const b = s.conn.connect(); // Switch: old interval cleared, none while the query is pending
        expect(s.intervals.size).toBe(0);
        s.queries[2].resolve(2);
        await b;
        expect(s.intervals.size).toBe(1);
    });

    it('send reports whether the message reached a live port', async () => {
        const s = setup();
        expect(s.conn.send({kind: 'reveal', start: 1, end: 2})).toBe(false); // Not connected yet
        const a = s.conn.connect();
        s.queries[0].resolve(1);
        await a;
        expect(s.conn.send({kind: 'reveal', start: 1, end: 2})).toBe(true);
        expect(s.ports[0].sent.at(-1)).toEqual({kind: 'reveal', start: 1, end: 2});
        s.ports[0].fireDisconnect();
        expect(s.conn.send({kind: 'reveal', start: 3, end: 3})).toBe(false);
        s.fire(500);
        s.queries[1].resolve(1);
        await tick();
        s.ports[1].postMessage = () => {
            throw new Error('Attempting to use a disconnected port object');
        };

        expect(s.conn.send({kind: 'reveal', start: 3, end: 3})).toBe(false);
    });

    it('shows no-pad when the active tab has no id', async () => {
        const s = setup();
        const a = s.conn.connect();
        s.queries[0].resolve(undefined);
        await a;
        expect(s.states[0].status).toBe('no-pad');
        expect(s.ports).toHaveLength(0);
    });

    it('disconnect flushes pending problem, stops ping/reconnect and cancels an in-flight connect', async () => {
        const s = setup();
        const a = s.conn.connect();
        s.queries[0].resolve(1);
        await a;
        s.conn.setProblem('unsent');
        s.conn.disconnect();
        expect(s.ports[0].sent.at(-1)).toEqual({kind: 'set-problem', text: 'unsent'});
        expect(s.ports[0].live).toBe(false);
        expect(s.intervals.size).toBe(0);

        const inflight = s.conn.connect();
        s.conn.disconnect();
        s.queries[1].resolve(2);
        await inflight;
        expect(s.ports).toHaveLength(1);
    });
});

describe('pinnedTabId', () => {
    it('reads a positive integer tab id from ?tab=', () => {
        expect(pinnedTabId('?tab=42')).toBe(42);
        expect(pinnedTabId('?x=1&tab=7')).toBe(7);
    });
    it('is undefined when absent or not a positive integer', () => {
        expect(pinnedTabId('')).toBeUndefined();
        expect(pinnedTabId('?tab=')).toBeUndefined();
        expect(pinnedTabId('?tab=abc')).toBeUndefined();
        expect(pinnedTabId('?tab=-3')).toBeUndefined();
        expect(pinnedTabId('?tab=1.5')).toBeUndefined();
    });
});

describe('isTabPanelMode', () => {
    it('is true only when ?panel=1 is present', () => {
        expect(isTabPanelMode('?tab=42&panel=1')).toBe(true);
        expect(isTabPanelMode('?panel=1')).toBe(true);
        expect(isTabPanelMode('?tab=42')).toBe(false);
        expect(isTabPanelMode('?tab=42&panel=0')).toBe(false);
        expect(isTabPanelMode('')).toBe(false);
    });
});
