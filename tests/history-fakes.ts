import type {StorageLike} from '../src/history/storage.js';
import type {Review, Snapshot} from '../src/shared/types.js';

/**
In-memory chrome.storage.local: values are structured-cloned like the real one, and every call yields.
*/
export function fakeStorage() {
    const data = new Map<string, unknown>();
    const writes: string[][] = [];
    const tick = () => new Promise(r => {
        setTimeout(r, 0);
    });
    const storage: StorageLike = {
        async get(keys) {
            await tick();
            const out: Record<string, unknown> = {};
            for (const k of typeof keys === 'string' ? [keys] : keys) {
                if (data.has(k)) {
                    out[k] = structuredClone(data.get(k));
                }
            }

            return out;
        },
        async set(items) {
            await tick();
            writes.push(Object.keys(items));
            for (const [k, v] of Object.entries(items)) {
                data.set(k, structuredClone(v));
            }
        },
        async remove(keys) {
            await tick();
            for (const k of typeof keys === 'string' ? [keys] : keys) {
                data.delete(k);
            }
        },
    };
    return {storage, data, writes};
}

export const snap = (code: string, versionId: number, capturedAt: number, language = 'python'): Snapshot => ({
    code, language, versionId, capturedAt,
});

export const review = (code: string, versionId: number, reviewedAt: number, extra: Partial<Review> = {}): Review => ({
    score: 4.5,
    scale: {min: 1, max: 6},
    summary: {
        overall: 'Works.', strengths: 'Clear names.', weaknesses: 'No tests.', complexity: 'O(n) time.',
    },
    issues: [{
        line: 2, endLine: 3, severity: 'warning', category: 'bug', message: 'Off by one.',
    }],
    questions: [{question: 'Why a dict?', why: 'Checks trade-offs.', lines: [1]}],
    reviewedCode: code,
    reviewedVersionId: versionId,
    reviewedAt,
    servedBy: 'mock-model',
    usage: {
        input: 100, cached: 0, output: 50, reasoning: 10,
    },
    ...extra,
});
