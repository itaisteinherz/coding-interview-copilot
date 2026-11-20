import {cleanup, fireEvent, render} from '@testing-library/preact';
import {
    afterEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest';
import {
    jumpProps,
    LineChip,
    RichText,
    type Jump,
} from '../src/sidepanel/ui.js';

afterEach(cleanup);

const track = () => {
    const calls: unknown[] = [];
    const jump: Jump = {
        onReveal(start, end) {
            calls.push(['reveal', start, end]);
        },
        onHover(source, lines) {
            calls.push(['hover', source, lines]);
        },
    };
    return {calls, jump};
};

const row = (jump: Jump, start = 4, end = 5) => {
    const {container} = render(<div class='issue' {...jumpProps(start, end, jump)}/>);
    return container.querySelector<HTMLElement>('.issue')!;
};

describe('RichText', () => {
    it('renders backtick spans as <code> without HTML parsing', () => {
        const {container} = render(<RichText as='p' class='msg' text='Uses `a<b>` and `x` <img src=x>'/>);
        const node = container.querySelector('p.msg')!;
        expect([...node.querySelectorAll('code')].map(c => c.textContent)).toEqual(['a<b>', 'x']);
        expect(node.textContent).toBe('Uses a<b> and x <img src=x>');
        expect(node.querySelector('img')).toBeNull();
    });

    it('is a span without a class by default', () => {
        const {container} = render(<RichText text='plain'/>);
        expect(container.innerHTML).toBe('<span>plain</span>');
    });
});

describe('LineChip', () => {
    it('is plain text without a jump', () => {
        const {container} = render(<LineChip line={4}/>);
        expect(container.innerHTML).toBe('<span class="ref">L4</span>');
    });

    it('is a button that reveals and hovers its line with a jump', () => {
        const t = track();
        const {container} = render(<LineChip line={4} jump={t.jump}/>);
        const chip = container.querySelector<HTMLButtonElement>('button.ref')!;
        expect(chip.type).toBe('button');
        expect(chip.textContent).toBe('L4');
        expect(chip.title).toBe('Show L4 in editor');
        fireEvent.mouseEnter(chip);
        chip.click();
        fireEvent.mouseLeave(chip);
        expect(t.calls).toEqual([['hover', 'pointer', {start: 4, end: 4}], ['reveal', 4, 4], ['hover', 'pointer', null]]);
    });
});

describe('jumpProps', () => {
    it('is a focusable button that says what a click does', () => {
        const node = row(track().jump);
        expect(node.getAttribute('role')).toBe('button');
        expect(node.tabIndex).toBe(0);
        expect(node.title).toBe('Show L4–5 in editor');
        expect(row(track().jump, 9, 9).title).toBe('Show L9 in editor');
    });

    it('click reveals', () => {
        const t = track();
        row(t.jump).click();
        expect(t.calls).toEqual([['reveal', 4, 5]]);
    });

    it('Enter and Space reveal; Space does not scroll the panel; other keys do nothing', () => {
        const t = track();
        const node = row(t.jump);
        node.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}));
        const space = new KeyboardEvent('keydown', {key: ' ', bubbles: true, cancelable: true});
        node.dispatchEvent(space);
        const other = new KeyboardEvent('keydown', {key: 'a', bubbles: true, cancelable: true});
        node.dispatchEvent(other);
        expect(t.calls).toEqual([['reveal', 4, 5], ['reveal', 4, 5]]);
        expect(space.defaultPrevented).toBe(true);
        expect(other.defaultPrevented).toBe(false);
    });

    it('pointer enter/leave report the lines, then null, and never reveal', () => {
        const t = track();
        const node = row(t.jump);
        fireEvent.mouseEnter(node);
        fireEvent.mouseLeave(node);
        expect(t.calls).toEqual([['hover', 'pointer', {start: 4, end: 5}], ['hover', 'pointer', null]]);
    });

    it('keyboard focus and blur report too', () => {
        const t = track();
        const node = row(t.jump);
        node.focus();
        node.blur();
        expect(t.calls).toEqual([['hover', 'focus', {start: 4, end: 5}], ['hover', 'focus', null]]);
    });

    it('focus from a click (not :focus-visible) does not report', () => {
        const t = track();
        const node = row(t.jump);
        vi.spyOn(node, 'matches').mockImplementation(selector => selector !== ':focus-visible');
        node.focus();
        expect(t.calls).toEqual([]);
    });

    it('works without onHover', () => {
        const calls: unknown[] = [];
        const node = row({
            onReveal(start, end) {
                calls.push([start, end]);
            },
        });
        fireEvent.mouseEnter(node);
        node.focus();
        node.click();
        expect(calls).toEqual([[4, 5]]);
    });
});
