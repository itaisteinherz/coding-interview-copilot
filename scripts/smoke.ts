// Manual smoke test: OPENAI_API_KEY=... npx tsx scripts/smoke.ts
import {readFileSync} from 'node:fs';
import {reviewCode} from '../src/review/client.js';
import {DEFAULT_SCALE} from '../src/shared/score.js';

const apiKey = process.env.OPENAI_API_KEY;
if (apiKey === undefined || apiKey === '') {
    console.log('OPENAI_API_KEY is not set; skipping the live smoke test (no network call made).');
    process.exit(0);
}

const code = readFileSync(new URL('fixtures/two-sum-buggy.py', import.meta.url), 'utf8');
const r = await reviewCode(
    {
        code, language: 'python', versionId: 1, capturedAt: Date.now(),
    },
    {problem: 'Two Sum: return indices of two numbers adding to target.', previousQuestions: [], pack: null},
    {
        apiKey, model: process.env.OPENAI_MODEL ?? 'gpt-6.2-astra', baseUrl: process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1', reasoningEffort: 'medium', scale: DEFAULT_SCALE,
    },
);
console.log(JSON.stringify(r, null, 2));
if ('kind' in r) {
    console.error('FAIL: error result');
    process.exit(1);
}

const checks = {
    'score <= 3.5': r.score <= 3.5,
    'has integrity issue': r.issues.some(i => i.category === 'integrity'),
    '>= 3 questions': r.questions.length >= 3,
};
console.log(checks);
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
