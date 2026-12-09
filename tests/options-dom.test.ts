import {readFileSync} from 'node:fs';
import {
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import {bindSettingCheckbox} from '../src/options/checkboxes.js';
import {syncBaseUrlField, syncKeyField} from '../src/options/provider.js';
import {bindScoreScale} from '../src/options/scale.js';
import type * as ReviewModels from '../src/review/models.js';
import {DEFAULT_SETTINGS, type Settings} from '../src/settings.js';
import {fakeStorage, flush} from './helpers/fixtures.js';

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

const html = readFileSync('static/options.html', 'utf8');
const openai = 'https://api.openai.com/v1';
const together = 'https://api.together.ai/v1';

describe('provider fields', () => {
    it('makes the base URL read-only for a preset provider and editable for Custom', () => {
        const input = document.createElement('input');
        syncBaseUrlField(input, 'together');
        expect(input.readOnly).toBe(true);
        expect(input.title).toContain('Custom');
        syncBaseUrlField(input, 'custom');
        expect(input.readOnly).toBe(false);
        expect(input.title).toBe('');
        syncBaseUrlField(input, 'openai');
        expect(input.readOnly).toBe(true);
    });

    const keyFields = () => ({
        label: document.createElement('label'),
        input: document.createElement('input'),
        test: document.createElement('button'),
        note: document.createElement('p'),
    });

    it('hides the API key field and shows the local note for a local provider', () => {
        const f = keyFields();
        syncKeyField(f, 'http://localhost:11434/v1');
        expect(f.label.hidden).toBe(true);
        expect(f.input.hidden).toBe(true);
        expect(f.note.hidden).toBe(false);
        expect(f.note.textContent).toBe('Runs on this computer: the candidate\'s code never leaves it. Start the app and load a model first.');
        expect(f.test.textContent).toBe('Test model');
    });

    it('shows the API key field for a hosted provider', () => {
        const f = keyFields();
        syncKeyField(f, 'http://127.0.0.1:1234/v1');
        syncKeyField(f, 'https://api.anthropic.com');
        expect(f.label.hidden).toBe(false);
        expect(f.input.hidden).toBe(false);
        expect(f.note.hidden).toBe(true);
        expect(f.test.textContent).toBe('Test key');
    });
});

describe('options checkboxes', () => {
    const box = () => {
        const input = document.createElement('input');
        input.type = 'checkbox';
        return input;
    };

    const toggle = (input: HTMLInputElement) => {
        input.checked = !input.checked;
        input.dispatchEvent(new Event('change'));
    };

    it('shows the stored value and saves each change under its key', async () => {
        const saved: Array<Partial<Settings>> = [];
        const save = async (p: Partial<Settings>) => {
            saved.push(p);
        };

        const auto = box();
        const highlight = box();
        const record = box();
        bindSettingCheckbox(auto, 'autoAnalyze', {...DEFAULT_SETTINGS, autoAnalyze: true}, save);
        bindSettingCheckbox(highlight, 'highlightInEditor', {...DEFAULT_SETTINGS, highlightInEditor: false}, save);
        bindSettingCheckbox(record, 'recordHistory', DEFAULT_SETTINGS, save);
        expect([auto.checked, highlight.checked, record.checked]).toEqual([true, false, true]);
        toggle(auto);
        toggle(highlight);
        toggle(record);
        await flush();
        expect(saved).toEqual([{autoAnalyze: false}, {highlightInEditor: true}, {recordHistory: false}]);
    });

    it('snaps back when the save fails, so the box never shows a value that is not stored', async () => {
        const input = box();
        bindSettingCheckbox(input, 'highlightInEditor', {...DEFAULT_SETTINGS, highlightInEditor: true}, async () => {
            throw new Error('storage');
        });
        toggle(input);
        expect(input.checked).toBe(false);
        await flush();
        expect(input.checked).toBe(true);
    });
});

describe('options score range', () => {
    let saved: Array<Partial<Settings>>;
    const save = async (p: Partial<Settings>) => {
        saved.push(p);
    };

    function mountRange() {
        const start = html.indexOf('<fieldset id="scoreRange"');
        const end = html.indexOf('</fieldset>', start) + '</fieldset>'.length;
        document.body.innerHTML = html.slice(start, end);
        const $ = (id: string) => document.querySelector<HTMLInputElement>(`#${id}`)!;
        return {min: $('scoreMin'), max: $('scoreMax'), message: document.querySelector<HTMLElement>('#scoreMsg')!};
    }

    function type(input: HTMLInputElement, value: string) {
        input.value = value;
        input.dispatchEvent(new Event('change'));
    }

    beforeEach(() => {
        saved = [];
    });

    it('has accessible lowest/highest whole-number fields under a "Score range" legend', () => {
        const {min, max} = mountRange();
        expect(document.querySelector('#scoreRange legend')!.textContent).toBe('Score range');
        for (const [input, name] of [[min, 'Lowest score'], [max, 'Highest score']] as const) {
            expect(input.getAttribute('aria-label')).toBe(name);
            expect(input.type).toBe('number');
            expect([input.min, input.max, input.step]).toEqual(['0', '100', '1']);
        }
    });

    it('shows the stored range and saves valid changes as scoreScale', async () => {
        const fields = mountRange();
        bindScoreScale(fields, DEFAULT_SETTINGS, save);
        expect([fields.min.value, fields.max.value]).toEqual(['1', '5']);
        type(fields.max, '100');
        await flush();
        type(fields.min, '0');
        await flush();
        expect(saved).toEqual([{scoreScale: {min: 1, max: 100}}, {scoreScale: {min: 0, max: 100}}]);
        expect(fields.message.textContent).toBe('');
    });

    it('shows an invalid range\'s error inline, marks aria-invalid, and saves nothing until fixed', async () => {
        const fields = mountRange();
        bindScoreScale(fields, DEFAULT_SETTINGS, save);
        type(fields.max, '2');
        expect(fields.message.textContent).toBe('The range must span at least 2 points.');
        expect(fields.message.className).toBe('msg error');
        expect([fields.min.getAttribute('aria-invalid'), fields.max.getAttribute('aria-invalid')]).toEqual(['true', 'true']);
        expect(fields.min.getAttribute('aria-describedby')).toBe('scoreMsg');
        type(fields.max, '101');
        expect(fields.message.textContent).toBe('The highest score must be 100 or less.');
        await flush();
        expect(saved).toEqual([]);
        type(fields.max, '10');
        await flush();
        expect(fields.message.textContent).toBe('');
        expect(fields.min.hasAttribute('aria-invalid')).toBe(false);
        expect(saved).toEqual([{scoreScale: {min: 1, max: 10}}]);
    });
});

describe('options page: key and URL', () => {
    const field = (id: string) => document.querySelector<HTMLInputElement>(`#${id}`)!;

    async function openPage() {
        const {storage} = fakeStorage();
        await storage.set({settings: {baseUrl: openai, model: 'gpt-6.2-astra', apiKeys: {'https://api.openai.com': 'sk-openai', 'https://api.together.ai': 'tg-together'}}});
        vi.stubGlobal('chrome', {storage: {local: storage}, permissions: {request: async () => true}});
        document.body.innerHTML = /<body>(?<page>[\s\S]*)<script/u.exec(html)!.groups!.page;
        vi.resetModules();
        await import('../src/options/main.js');
        await flush();
        sent.length = 0;
    }

    beforeEach(async () => {
        await openPage();
    });

    it('Test key right after a base URL edit sends the new origin\'s key, never the old one', async () => {
        field('baseUrl').value = together;
        field('baseUrl').dispatchEvent(new Event('blur'));
        field('test').click();
        await flush();
        const tests = sent.filter(s => s.kind === 'test');
        expect(tests).toEqual([{kind: 'test', apiKey: 'tg-together', baseUrl: together}]);
    });

    it('the model list never pairs a key with another origin after the provider select changes', async () => {
        const select = document.querySelector<HTMLSelectElement>('#provider')!;
        select.value = 'together';
        select.dispatchEvent(new Event('change'));
        field('refreshModels').click();
        await flush();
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
        await flush();
        expect(sent).toEqual([]);
        expect(document.querySelector<HTMLSelectElement>('#model')!.value).toBe('__other__');
        const allowButton = document.querySelector<HTMLButtonElement>('#baseUrlMsg button')!;
        expect(allowButton.textContent).toBe('Allow access');

        isAllowed = true;
        allowButton.click();
        await flush();
        expect(sent).toEqual([{kind: 'models', apiKey: '', baseUrl: 'http://localhost:11434/v1'}]);
        expect(document.querySelector<HTMLSelectElement>('#model')!.value).toBe('m1');
        expect(document.querySelector('#baseUrlMsg')!.textContent).toBe('');

        // Blurring an already-permitted local URL checks contains() without calling request().
        permissions.request.mockClear();
        field('baseUrl').dispatchEvent(new Event('blur'));
        await flush();
        expect(permissions.request).not.toHaveBeenCalled();
    });
});
