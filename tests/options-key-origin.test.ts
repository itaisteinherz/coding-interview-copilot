import {readFileSync} from 'node:fs';
import {
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import type * as ReviewModels from '../src/review/models.js';
import {fakeStorage} from './history-fakes.js';

const sent: Array<{kind: 'test' | 'models'; apiKey: string; baseUrl: string}> = [];
vi.mock('../src/review/models.js', async importOriginal => ({
    ...await importOriginal<typeof ReviewModels>(),
    async checkKey(o: {apiKey: string; baseUrl: string}) {
        sent.push({kind: 'test', apiKey: o.apiKey, baseUrl: o.baseUrl});
        return null;
    },
    async listModels(o: {apiKey: string; baseUrl: string}) {
        sent.push({kind: 'models', apiKey: o.apiKey, baseUrl: o.baseUrl});
        return {models: ['m1']};
    },
}));

const openai = 'https://api.openai.com/v1';
const together = 'https://api.together.ai/v1';
const html = readFileSync('static/options.html', 'utf8');
const field = (id: string) => document.querySelector<HTMLInputElement>(`#${id}`)!;
const settle = async () => new Promise(r => {
    setTimeout(r, 50);
});

async function openPage() {
    const {storage} = fakeStorage();
    await storage.set({settings: {baseUrl: openai, model: 'gpt-6.2-astra', apiKeys: {'https://api.openai.com': 'sk-openai', 'https://api.together.ai': 'tg-together'}}});
    vi.stubGlobal('chrome', {storage: {local: storage}, permissions: {request: async () => true}});
    document.body.innerHTML = /<body>(?<page>[\s\S]*)<script/u.exec(html)!.groups!.page;
    vi.resetModules();
    await import('../src/options/main.js');
    await settle();
    sent.length = 0;
}

describe('options page: key and URL', () => {
    beforeEach(async () => {
        await openPage();
    });

    it('Test key right after a base URL edit sends the new origin\'s key, never the old one', async () => {
        field('baseUrl').value = together;
        field('baseUrl').dispatchEvent(new Event('blur'));
        field('test').click();
        await settle();
        const tests = sent.filter(s => s.kind === 'test');
        expect(tests).toEqual([{kind: 'test', apiKey: 'tg-together', baseUrl: together}]);
    });

    it('the model list never pairs a key with another origin after the provider select changes', async () => {
        const select = document.querySelector<HTMLSelectElement>('#provider')!;
        select.value = 'together';
        select.dispatchEvent(new Event('change'));
        field('refreshModels').click();
        await settle();
        expect(sent.length).toBeGreaterThan(0);
        for (const request of sent) {
            expect(request).toMatchObject({apiKey: 'tg-together', baseUrl: together});
        }
    });

    it('local provider: checks existing permission on blur, clears stale models when refused, and loads via Allow access', async () => {
        let isAllowed = false;
        const permissions = {
            contains: vi.fn(async () => isAllowed),
            request: vi.fn(async () => isAllowed),
        };
        vi.stubGlobal('chrome', {storage: chrome.storage, permissions});
        const select = document.querySelector<HTMLSelectElement>('#provider')!;
        select.value = 'ollama';
        select.dispatchEvent(new Event('change'));
        await settle();
        expect(sent).toEqual([]);
        expect(document.querySelector<HTMLSelectElement>('#model')!.value).toBe('__other__');
        const allowButton = document.querySelector<HTMLButtonElement>('#baseUrlMsg button')!;
        expect(allowButton.textContent).toBe('Allow access');

        isAllowed = true;
        allowButton.click();
        await settle();
        expect(sent).toEqual([{kind: 'models', apiKey: '', baseUrl: 'http://localhost:11434/v1'}]);
        expect(document.querySelector<HTMLSelectElement>('#model')!.value).toBe('m1');
        expect(document.querySelector('#baseUrlMsg')!.textContent).toBe('');

        // Blurring an already-permitted local URL checks contains() without calling request().
        permissions.request.mockClear();
        field('baseUrl').dispatchEvent(new Event('blur'));
        await settle();
        expect(permissions.request).not.toHaveBeenCalled();
    });
});
