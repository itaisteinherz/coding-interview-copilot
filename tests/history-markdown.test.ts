import process from 'node:process';
import {
    beforeAll,
    describe,
    expect,
    it,
} from 'vitest';
import {diffStats, lineDiff, unifiedDiff} from '../src/shared/diff.js';
import {exportFileName, fence, sessionMarkdown} from '../src/history/markdown.js';
import {addReview, addSnapshot, newSession} from '../src/history/session.js';
import {review, snap} from './history-fakes.js';

beforeAll(() => {
    process.env.TZ = 'UTC';
});

const t0 = Date.UTC(2026, 10, 19, 14, 3, 12);

function session() {
    const s = newSession('s1', 'https://rustpad.io/#abc', t0);
    addSnapshot(s, snap('def f(a):\n    return a', 41, t0), {now: t0, problem: 'Return the input.\n\nKeep it short.'});
    addSnapshot(s, snap('def f(a):\n    return a + 1', 42, t0 + 20_000), {now: t0 + 20_000});
    addReview(s, review('def f(a):\n    return a + 1', 42, t0 + 30_000, {score: 3.5}), snap('def f(a):\n    return a + 1', 42, t0 + 20_000), {now: t0 + 30_000});
    addSnapshot(s, snap('def f(a):\n    # fix\n    return a', 43, t0 + 60_000), {now: t0 + 60_000});
    addSnapshot(s, snap('def f(a):\n    # fix\n    return a\n', 44, t0 + 120_000), {now: t0 + 120_000});
    return s;
}

describe('line diff', () => {
    it('lists every line with old/new numbers', () => {
        const d = lineDiff('a\nb\nc', 'a\nx\nc\nd');
        expect(d.map(l => `${l.op}:${l.text}:${l.oldNo}:${l.newNo}`)).toEqual([
            'same:a:1:1', 'del:b:2:null', 'add:x:null:2', 'same:c:3:3', 'add:d:null:4',
        ]);
        expect(diffStats(d)).toEqual({added: 2, removed: 1});
        expect(lineDiff('', 'a').map(l => l.op)).toEqual(['add']);
    });

    it('renders unified hunks with context', () => {
        const before = Array.from({length: 20}, (_, i) => `l${i + 1}`).join('\n');
        const after = before.replace('l2\n', 'L2\n').replace('l19', 'L19');
        expect(unifiedDiff(before, after, 1)).toBe('@@ -1,3 +1,3 @@\n l1\n-l2\n+L2\n l3\n@@ -18,3 +18,3 @@\n l18\n-l19\n+L19\n l20');
        expect(unifiedDiff('a', 'a')).toBe('');
        expect(unifiedDiff('', 'a')).toBe('@@ -0,0 +1,1 @@\n+a');
    });
});

describe('markdown export', () => {
    it('names the file after the pad and start time', () => {
        expect(exportFileName(session())).toBe('interview-abc-2026-11-19-1403.md');
        expect(exportFileName(newSession('x', 'https://pad.example.com/', t0))).toBe('interview-pad-example-com-2026-11-19-1403.md');
    });

    it('shows each review out of its own scale; a review saved before scales existed is out of 6', () => {
        const s = session();
        const code = 'def f(a):\n    # fix\n    return a\n';
        addReview(s, review(code, 44, t0 + 130_000, {score: 73, scale: {min: 0, max: 100}}), snap(code, 44, t0 + 120_000), {now: t0 + 130_000});
        const md = sessionMarkdown(s);
        expect(md).toContain('### 14:03:42 — Review: 3.5 / 6');
        expect(md).toContain('### 14:05:22 — Review: 73 / 100');
        expect(md).toContain('- **Final score:** 73 / 100');
    });

    it('renders header, problem and a chronological timeline', () => {
        const md = sessionMarkdown(session());
        expect(md).toContain('# Interview: abc');
        expect(md).toContain('- **Pad:** <https://rustpad.io/#abc>');
        expect(md).toContain('- **Started:** 2026-11-19 14:03:12');
        expect(md).toContain('- **Ended:** 2026-11-19 14:05:12');
        expect(md).toContain('- **Duration:** 2 min');
        expect(md).toContain('- **Final score:** 3.5 / 6');
        expect(md).toContain('## Problem statement\n\n> Return the input.\n>\n> Keep it short.');
        const headings = md.split('\n').filter(l => l.startsWith('### '));
        expect(headings).toEqual([
            '### 14:03:12 — Code (v41)',
            '### 14:03:32 — Code (v42) · reviewed',
            '### 14:03:42 — Review: 3.5 / 6',
            '### 14:04:12 — Code (v43)',
            '### 14:05:12 — Code (v44) · final',
        ]);
        expect(md).toContain('```python\ndef f(a):\n    return a\n```');
        expect(md).toContain('```diff\n@@ -1,2 +1,2 @@\n def f(a):\n-    return a\n+    return a + 1\n```');
        expect(md).toContain('- **Overall:** Works.\n- **Strengths:** Clear names.\n- **Issues:** No tests.\n- **Complexity:** O(n) time.');
        expect(md).toContain('- **warning** (bug), lines 2–3: Off by one.');
        expect(md).toContain('1. Why a dict? (line 1)\n   _Why:_ Checks trade-offs.');
        expect(md).toContain('_reviewed code v42 (14:03:32) · model mock-model · 100 tokens in, 50 out_');
        // V43 is neither first, reviewed nor final: diff only.
        const v43 = md.slice(md.indexOf('Code (v43)'), md.indexOf('Code (v44)'));
        expect(v43).not.toContain('```python');
        expect(v43).toContain('```diff');
    });

    it('uses a longer fence when the code contains backtick runs', () => {
        expect(fence('a ``` b\n````', 'md')).toBe('`````md\na ``` b\n````\n`````');
        const s = newSession('s1', 'https://rustpad.io/#x', t0);
        addSnapshot(s, snap('s = """```"""\nprint(s)', 1, t0), {now: t0});
        const md = sessionMarkdown(s);
        expect(md).toContain('````python\ns = """```"""\nprint(s)\n````');
    });

    it('renders a session never reviewed', () => {
        const s = newSession('s1', 'https://rustpad.io/#x', t0);
        addSnapshot(s, snap('x = 1', 1, t0), {now: t0});
        expect(sessionMarkdown(s)).toContain('- **Final score:** not reviewed');
    });

    it('exports pre-v0.6.0 reviews lacking scale and structured summary without throwing', () => {
        const s = session();
        const r = s.reviews[0] as unknown as Record<string, unknown>;
        delete r.scale;
        r.summary = 'Legacy summary text.';
        const md = sessionMarkdown(s);
        expect(md).toContain('### 14:03:42 — Review: 3.5');
        expect(md).toContain('Legacy summary text.');
        expect(md).toContain('- **Final score:** 3.5');
    });

    it('normalizes reversed issue line ranges (endLine < line) via issueRange', () => {
        const s = session();
        s.reviews[0].issues.push({
            line: 10, endLine: 5, severity: 'error', category: 'bug', message: 'Reversed range.',
        });
        const md = sessionMarkdown(s);
        expect(md).toContain('- **error** (bug), line 10: Reversed range.');
        expect(md).not.toContain('10–5');
    });
});
