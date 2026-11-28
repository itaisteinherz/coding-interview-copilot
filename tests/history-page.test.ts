import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {describe, expect, it} from 'vitest';
import {createHistoryPage} from '../src/history/page.js';
import {renderList, renderSession} from '../src/history/render.js';
import {
    addReview,
    addSnapshot,
    metaOf,
    newSession,
} from '../src/history/session.js';
import {createLock, saveSession} from '../src/history/storage.js';
import type {SessionMeta} from '../src/history/types.js';
import {fakeStorage, review, snap} from './history-fakes.js';

const t0 = Date.UTC(2026, 10, 19, 14, 0, 0);
const evil = '<img src=x onerror="globalThis.pwned=1">';

function session(id = 's1', at = t0) {
    const s = newSession(id, `https://rustpad.io/#${id}`, at);
    addSnapshot(s, snap('x = 1', 1, at), {now: at, problem: 'Sum two numbers'});
    addSnapshot(s, snap(`x = 1\ny = "${evil}"`, 2, at + 60_000), {now: at + 60_000});
    addReview(s, review(`x = 1\ny = "${evil}"`, 2, at + 70_000, {
        score: 3.5,
        summary: {
            overall: evil, strengths: 'S', weaknesses: 'W', complexity: 'C',
        },
    }), snap('', 2, at + 60_000), {now: at + 70_000});
    addSnapshot(s, snap('x = 2', 3, at + 120_000), {now: at + 120_000});
    return s;
}

const text = (element: Element | null | undefined) => element?.textContent?.replaceAll(/\s+/gu, ' ').trim();

describe('history page rendering', () => {
    it('lists index rows as earlier versions stored them (lastScore and lastScale, or neither)', () => {
        const list = document.createElement('ul');
        const row = (id: string, extra: object) => ({
            id, padUrl: `https://rustpad.io/#${id}`, startedAt: t0, lastActivityAt: t0, language: 'python', snapshotCount: 1, reviewCount: 1, ...extra,
        }) as unknown as SessionMeta;
        renderList(list, [row('a', {lastScore: 4, lastScale: {min: 1, max: 5}}), row('b', {lastScore: null}), row('c', {lastScore: 3})], undefined, () => {});
        expect([...list.querySelectorAll('.score')].map(element => element.textContent)).toEqual(['4 / 5', '–', '–']);
    });

    it('lists sessions newest first with pad, counts and last score', () => {
        const list = document.createElement('ul');
        const picked: string[] = [];
        renderList(list, [metaOf(session('old', t0)), metaOf(session('new', t0 + 86_400_000))], 'old', id => {
            picked.push(id);
        });
        const items = [...list.querySelectorAll('button.session')];
        expect(items.map(b => (b as HTMLElement).dataset.id)).toEqual(['new', 'old']);
        expect(text(items[1])).toContain('old');
        expect(text(items[1])).toContain('2 min · 3 snapshots · 1 review');
        expect(text(items[1])).toContain('3.5 / 6');
        expect(items[1].getAttribute('aria-current')).toBe('true');
        (items[0] as HTMLButtonElement).click();
        expect(picked).toEqual(['new']);
    });

    it('shows a session\'s last score out of its own scale', () => {
        const s = session('scaled', t0);
        addReview(s, review('x = 2', 3, t0 + 130_000, {score: 4, scale: {min: 1, max: 5}}), snap('x = 2', 3, t0 + 120_000), {now: t0 + 130_000});
        const list = document.createElement('ul');
        renderList(list, [metaOf(s)], 'scaled', () => {});
        expect(text(list.querySelector('button.session'))).toContain('4 / 5');
        const root = document.createElement('div');
        renderSession(root, s, {onExport() {}, onDelete() {}}, new Set());
        expect(text(root)).toContain('Review 4 / 5');
        expect(text(root)).toContain('final score 4 / 5');
    });

    it('shows a timeline of snapshots and reviews, code as text with line numbers and a diff', () => {
        const detail = document.createElement('main');
        const s = session();
        const open = new Set([s.reviews[0].snapshotSeq]);
        let exported = 0;
        renderSession(detail, s, {
            onExport() {
                exported++;
            },
            onDelete() {},
        }, open);
        const entries = [...detail.querySelectorAll(':scope .timeline > .entry')];
        expect(entries.map(entry => entry.className)).toEqual(['entry snapshot', 'entry snapshot', 'entry review', 'entry snapshot']);
        expect(text(entries[1].querySelector('summary'))).toMatch(/Code v2 \+1 −0reviewed/u);
        // The reviewed snapshot is open: full code with line numbers, the added line marked.
        const lines = [...entries[1].querySelectorAll('.line')];
        expect(lines.map(l => [l.className, text(l.querySelector('.no')), l.querySelector('.text')?.textContent])).toEqual([
            ['line same', '1', 'x = 1'],
            ['line add', '2', `y = "${evil}"`],
        ]);
        // Closed snapshot: built when opened.
        const last = entries[3] as HTMLDetailsElement;
        expect(last.querySelector('.line')).toBeNull();
        last.open = true;
        last.dispatchEvent(new Event('toggle'));
        expect([...last.querySelectorAll('.line')].map(l => l.className)).toEqual(['line del', 'line del', 'line add']);
        expect(open.has(s.snapshots[2].seq)).toBe(true);
        // The review: score, bullets, issues, questions.
        expect(text(entries[2].querySelector('h3'))).toContain('Review 3.5 / 6');
        expect([...entries[2].querySelectorAll(':scope ul.summary li')].map(li => text(li))).toEqual([`Overall: ${evil}`, 'Strengths: S', 'Issues: W', 'Complexity: C']);
        expect(text(entries[2].querySelector('ul.issues'))).toContain('L2–3 · bug Off by one.');
        expect(text(entries[2].querySelector('ol.questions'))).toContain('Why a dict?');
        // Candidate code and model text never become markup.
        expect(detail.querySelector('img')).toBeNull();
        (detail.querySelector<HTMLButtonElement>('button.primary')!).click();
        expect(exported).toBe(1);
    });

    it('loads from storage, exports the selected session and deletes with confirmation', async () => {
        const fake = fakeStorage();
        const a = session('a', t0);
        const b = session('b', t0 + 3_600_000);
        await saveSession(fake.storage, a, {});
        await saveSession(fake.storage, b, {a: metaOf(a)});
        const list = document.createElement('ul');
        const detail = document.createElement('main');
        const clearButton = document.createElement('button');
        const status = document.createElement('p');
        const downloads: Array<[string, string]> = [];
        const answers = [false, true, true];
        const page = createHistoryPage({
            storage: fake.storage,
            lock: createLock(undefined),
            list,
            detail,
            deleteAll: clearButton,
            status,
            confirm: () => answers.shift()!,
            download(name, body) {
                downloads.push([name, body]);
            },
            isRecording: async () => false,
        });
        await page.refresh();
        expect(page.selectedId).toBe('b');
        expect(status.textContent).toContain('Recording is off');
        (detail.querySelector<HTMLButtonElement>('button.primary')!).click();
        expect(downloads[0][0]).toMatch(/^interview-b-2026-11-19-\d{4}\.md$/u);
        expect(downloads[0][1]).toContain('# Interview: b');

        const del = () => {
            detail.querySelector<HTMLButtonElement>('button.danger')!.click();
        };

        del(); // Declined
        await new Promise(r => {
            setTimeout(r, 50);
        });
        expect(list.querySelectorAll('li')).toHaveLength(2);
        del();
        await new Promise(r => {
            setTimeout(r, 50);
        });
        expect([...list.querySelectorAll('button.session')].map(x => (x as HTMLElement).dataset.id)).toEqual(['a']);
        clearButton.click();
        await new Promise(r => {
            setTimeout(r, 50);
        });
        expect(list.querySelectorAll('li')).toHaveLength(0);
        expect(clearButton.disabled).toBe(true);
        expect(text(detail)).toContain('No sessions yet');
    });

    it('opens on the newest session of the pad given as initialPad (the panel\'s ?pad=), else the newest overall', async () => {
        const fake = fakeStorage();
        const a1 = session('a', t0);
        const a2 = newSession('a2', 'https://rustpad.io/#a', t0 + 7_200_000);
        addSnapshot(a2, snap('y = 1', 1, t0 + 7_200_000), {now: t0 + 7_200_000});
        const b = session('b', t0 + 9_000_000);
        await saveSession(fake.storage, a1, {});
        await saveSession(fake.storage, a2, {a: metaOf(a1)});
        await saveSession(fake.storage, b, {a: metaOf(a1), a2: metaOf(a2)});
        const open = async (initialPad?: string) => {
            const page = createHistoryPage({
                storage: fake.storage,
                lock: createLock(undefined),
                list: document.createElement('ul'),
                detail: document.createElement('main'),
                deleteAll: document.createElement('button'),
                status: document.createElement('p'),
                confirm: () => false,
                download() {},
                isRecording: async () => true,
                initialPad,
            });
            await page.refresh();
            return page.selectedId;
        };

        expect(await open('https://rustpad.io/#a')).toBe('a2');
        expect(await open('https://rustpad.io/#unknown')).toBe('b');
        expect(await open()).toBe('b');
    });

    it('renders pre-v0.6.0 sessions lacking scale and structured summary without throwing', () => {
        const legacy = session('legacy', t0);
        const r = legacy.reviews[0] as unknown as Record<string, unknown>;
        delete r.scale;
        r.summary = 'Legacy free-text summary.';
        const detail = document.createElement('main');
        renderSession(detail, legacy, {onExport() {}, onDelete() {}}, new Set());
        expect(text(detail)).toContain('Review 3.5');
        expect(text(detail)).toContain('Legacy free-text summary.');
    });

    it('src/history never assigns innerHTML (all text goes in as text nodes)', () => {
        for (const f of readdirSync('src/history')) {
            expect(readFileSync(join('src/history', f), 'utf8'), f).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/u);
        }
    });
});
