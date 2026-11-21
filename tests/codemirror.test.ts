import {
    afterEach,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import {findCodeMirror} from '../src/page/codemirror.js';
import {installResizeObserver, makeCm5, makeCm6} from './fake-codemirror.js';

const CODE = Array.from({length: 20}, (_, n) => `line ${n + 1}`).join('\n');
const flush = async () => vi.advanceTimersByTimeAsync(0);
const mark = (start: number, end: number, kind: 'integrity' | 'error' | 'warning' | 'info' = 'warning') => ({
    start, end, kind, message: 'm',
});

let doc: Document;
let resize: ReturnType<typeof installResizeObserver>;
beforeEach(() => {
    vi.useFakeTimers();
    doc = document.implementation.createHTMLDocument('pad');
    resize = installResizeObserver();
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('findCodeMirror', () => {
    it.each(['cmTile', 'rootView', 'view'] as const)('finds a CodeMirror 6 view through %s', via => {
        makeCm6(doc, 'x = 1', {via});
        expect(findCodeMirror(doc)?.read()).toEqual({code: 'x = 1', language: 'python', versionId: 1});
    });

    it('finds a CodeMirror 5 instance', () => {
        makeCm5(doc, 'y = 2', 'text/x-python');
        expect(findCodeMirror(doc)?.read()).toEqual({code: 'y = 2', language: 'text/x-python', versionId: 1});
    });

    it('returns null without an editor, or with editor-looking elements that carry none', () => {
        expect(findCodeMirror(doc)).toBeNull();
        const content = doc.createElement('div');
        content.className = 'cm-content';
        const cm5 = doc.createElement('div');
        cm5.className = 'CodeMirror';
        Object.assign(cm5, {CodeMirror: {}});
        doc.body.append(content, cm5);
        expect(findCodeMirror(doc)).toBeNull();
    });
});

describe('CodeMirror 5', () => {
    it('reads the mode name from a mode object, and the change generation as the version', () => {
        const f = makeCm5(doc, 'a', {name: 'javascript', json: true});
        const ed = findCodeMirror(doc)!;
        f._edit('ab');
        expect(ed.read()).toEqual({code: 'ab', language: 'javascript', versionId: 2});
        expect(f.cm.changeGeneration).toHaveBeenCalledWith();
    });

    it('setHighlights adds its own line classes, and later removes exactly those', () => {
        const f = makeCm5(doc, CODE);
        f.cm.addLineClass(0, 'background', 'page-own'); // The page's own class must survive.
        const ed = findCodeMirror(doc)!;
        ed.setHighlights([mark(2, 3), mark(5, 5, 'error')]);
        expect(f.classes()).toEqual(['1|background|page-own', '2|background|cic-line cic-warning', '3|background|cic-line cic-warning', '5|background|cic-line cic-error']);
        ed.setHighlights([mark(7, 7, 'integrity')]);
        expect(f.classes()).toEqual(['1|background|page-own', '7|background|cic-line cic-integrity']);
        ed.setHighlights([]);
        expect(f.classes()).toEqual(['1|background|page-own']);
    });

    it('setHover adds one active line class set, separate from the issue classes', () => {
        const f = makeCm5(doc, CODE);
        const ed = findCodeMirror(doc)!;
        ed.setHighlights([mark(2, 3)]);
        ed.setHover({start: 3, end: 4, kind: 'ref'});
        expect(f.classes()).toEqual(['2|background|cic-line cic-warning', '3|background|cic-active cic-ref', '3|background|cic-line cic-warning', '4|background|cic-active cic-ref']);
        ed.setHover(null);
        expect(f.classes()).toEqual(['2|background|cic-line cic-warning', '3|background|cic-line cic-warning']);
    });

    it('reveal scrolls the range into view and calls no mutator', () => {
        const f = makeCm5(doc, CODE);
        findCodeMirror(doc)!.reveal(12, 14);
        expect(f.cm.scrollIntoView.mock.calls).toEqual([[{from: {line: 11, ch: 0}, to: {line: 13, ch: 0}}, 40]]);
    });

    it('onChange fires on a change, and stops after unsubscribing', () => {
        const f = makeCm5(doc, 'a');
        const ed = findCodeMirror(doc)!;
        const cb = vi.fn<() => void>();
        const off = ed.onChange(cb);
        f._edit('b');
        expect(cb).toHaveBeenCalledTimes(1);
        off();
        f._edit('c');
        expect(cb).toHaveBeenCalledTimes(1);
        expect(f.listenerCount()).toBe(0);
    });

    it('dispose removes its line classes and its listener', () => {
        const f = makeCm5(doc, CODE);
        const ed = findCodeMirror(doc)!;
        ed.onChange(vi.fn<() => void>());
        ed.setHighlights([mark(2, 2)]);
        ed.setHover({start: 4, end: 4, kind: 'error'});
        ed.dispose();
        expect(f.classes()).toEqual([]);
        expect(f.listenerCount()).toBe(0);
    });
});

describe('CodeMirror 6', () => {
    it('reads "plaintext" when the content DOM names no language', () => {
        makeCm6(doc, 'x', {language: null});
        expect(findCodeMirror(doc)!.read().language).toBe('plaintext');
    });

    it('overlay boxes sit at the lineBlockAt tops, inside the scroller and outside the content DOM', () => {
        const f = makeCm6(doc, CODE);
        const contentBefore = f.contentDOM.outerHTML;
        const ed = findCodeMirror(doc)!;
        ed.setHighlights([mark(2, 3), mark(5, 5, 'error')]);
        ed.setHover({start: 5, end: 5, kind: 'error'});
        expect(f.boxes()).toEqual([[20, 40, 'cic-line cic-warning'], [80, 20, 'cic-line cic-error'], [80, 20, 'cic-active cic-error']]);
        expect(f.scrollDOM.querySelector('.cic-overlay')!.parentElement).toBe(f.scrollDOM);
        expect(f.contentDOM.outerHTML).toBe(contentBefore);
        ed.setHover(null);
        ed.setHighlights([]);
        expect(f.boxes()).toEqual([]);
    });

    it('repositions the boxes when the scroller resizes', () => {
        const f = makeCm6(doc, CODE);
        const ed = findCodeMirror(doc)!;
        ed.setHighlights([mark(3, 3)]);
        expect(resize.targets()).toEqual([f.scrollDOM]);
        f.view.lineBlockAt.mockImplementation(() => ({top: 99, height: 30}));
        resize.fire();
        expect(f.boxes()).toEqual([[99, 30, 'cic-line cic-warning']]);
    });

    it('onChange fires on a doc change, and the version increments', async () => {
        const f = makeCm6(doc, 'a');
        const ed = findCodeMirror(doc)!;
        const cb = vi.fn<() => void>();
        ed.onChange(cb);
        f._edit('ab');
        await flush();
        expect(cb).toHaveBeenCalledTimes(1);
        expect(ed.read()).toEqual({code: 'ab', language: 'python', versionId: 2});
        f.contentDOM.dataset.focusVisible = 'x'; // DOM churn without a new doc: no change
        f.contentDOM.append(doc.createTextNode(''));
        await flush();
        expect(cb).toHaveBeenCalledTimes(1);
        expect(ed.read().versionId).toBe(2);
    });

    it('notices a doc change that leaves the content DOM alone (outside the viewport) within a second', async () => {
        const f = makeCm6(doc, 'a');
        const ed = findCodeMirror(doc)!;
        const cb = vi.fn<() => void>();
        ed.onChange(cb);
        f._editOffscreen('ab');
        await vi.advanceTimersByTimeAsync(1000);
        expect(cb).toHaveBeenCalledTimes(1);
        expect(ed.read().versionId).toBe(2);
    });

    it('repositions the boxes on a doc change', async () => {
        const f = makeCm6(doc, CODE);
        const ed = findCodeMirror(doc)!;
        ed.onChange(vi.fn<() => void>());
        ed.setHighlights([mark(3, 3)]);
        f.view.lineBlockAt.mockImplementation(() => ({top: 7, height: 20}));
        f._edit(CODE + '\nmore');
        await flush();
        expect(f.boxes()).toEqual([[7, 20, 'cic-line cic-warning']]);
    });

    it('repositions the boxes when CodeMirror redraws its content without a doc change (lines measured on scroll)', async () => {
        const f = makeCm6(doc, CODE);
        const ed = findCodeMirror(doc)!;
        const cb = vi.fn<() => void>();
        ed.onChange(cb);
        ed.setHighlights([mark(15, 15)]);
        expect(f.boxes()).toEqual([[280, 20, 'cic-line cic-warning']]);
        // Lines above 15 turned out taller once measured: CodeMirror redraws, the doc is the same object.
        f.view.lineBlockAt.mockImplementation(() => ({top: 410, height: 20}));
        f.contentDOM.append(doc.createElement('div'));
        await flush();
        expect(f.boxes()).toEqual([[410, 20, 'cic-line cic-warning']]);
        expect(cb).not.toHaveBeenCalled();
    });

    it('reveal centres an off-screen range by scrolling the scroller, and leaves a visible one alone', () => {
        const f = makeCm6(doc, CODE); // 20 px lines, a 100 px scroller
        const ed = findCodeMirror(doc)!;
        ed.reveal(2, 3); // 20..60 is visible at scrollTop 0
        expect(f.scrollDOM.scrollTop).toBe(0);
        ed.reveal(15, 16); // 280..320: centre 300 - 50
        expect(f.scrollDOM.scrollTop).toBe(250);
        ed.reveal(1, 1); // 0..20, above the viewport: centred would be negative
        expect(f.scrollDOM.scrollTop).toBe(0);
    });

    it('never calls dispatch, focus or any other view mutator (the fakes throw)', async () => {
        const f = makeCm6(doc, CODE);
        const ed = findCodeMirror(doc)!;
        ed.onChange(vi.fn<() => void>());
        ed.setHighlights([mark(2, 3)]);
        ed.setHover({start: 2, end: 2, kind: 'warning'});
        ed.reveal(18, 19);
        f._edit(CODE + '\nx');
        await vi.advanceTimersByTimeAsync(1000);
        resize.fire();
        ed.dispose();
        expect(f.scrollDOM.scrollTop).toBeGreaterThan(0);
    });

    it('dispose removes the overlay and stops observing', async () => {
        const f = makeCm6(doc, CODE);
        const ed = findCodeMirror(doc)!;
        const cb = vi.fn<() => void>();
        ed.onChange(cb);
        ed.setHighlights([mark(2, 3)]);
        ed.dispose();
        expect(f.scrollDOM.querySelector('.cic-overlay')).toBeNull();
        expect(resize.liveCount()).toBe(0);
        f._edit('changed');
        await vi.advanceTimersByTimeAsync(2000);
        expect(cb).not.toHaveBeenCalled();
    });
});
