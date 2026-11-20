/**
Small pieces and formatting helpers shared by the panel's components.
*/
import type {ComponentChildren} from 'preact';
import type {HoverSource, Lines} from './hover.js';

export type Jump = {
    onReveal(start: number, end: number): void;
    onHover?(source: HoverSource, lines: Lines | null): void;
};

export const rangeText = (start: number, end: number) => (end > start ? `L${start}–${end}` : `L${start}`);
export const shortTime = (at: number) => new Date(at).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'});
export const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
export const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const seconds = (ms: number) => Math.max(0, Math.round(ms / 1000));
export const lineCount = (code: string) => code.split('\n').length;

type RichTextProps = {
    text: string;
    as?: 'span' | 's' | 'p' | 'dd';
    class?: string;
    children?: ComponentChildren;
};

/**
Model text with `backtick` spans as <code>; rendered as text, never parsed as HTML. `children` follow the text.
*/
export function RichText({text, as: Tag = 'span', class: cls, children}: RichTextProps) {
    return (
        <Tag class={cls}>
            {text.split(/`(?<code>[^`]+)`/u).map((part, index) => (index % 2 === 1 ? <code>{part}</code> : part))}
            {children}
        </Tag>
    );
}

/**
Keyboard focus only: a row focused by a click shouldn't stay highlighted once the pointer leaves it.
*/
function isKeyboardFocus(node: HTMLElement): boolean {
    try {
        return node.matches(':focus-visible');
    } catch {
        return true; // Selector unsupported: treat any focus as keyboard focus
    }
}

/**
Props that make an element reveal `start..end` in the editor on click, Enter or Space (Space doesn't scroll the panel),
and highlight it there while hovered or keyboard-focused.
*/
export function jumpProps(start: number, end: number, {onReveal, onHover}: Jump) {
    const lines = {start, end};
    return {
        role: 'button' as const,
        tabIndex: 0,
        title: `Show ${rangeText(start, end)} in editor`,
        onClick() {
            onReveal(start, end);
        },
        onKeyDown(event: KeyboardEvent) {
            if (event.key !== 'Enter' && event.key !== ' ') {
                return;
            }

            event.preventDefault();
            onReveal(start, end);
        },
        onMouseEnter() {
            onHover?.('pointer', lines);
        },
        onMouseLeave() {
            onHover?.('pointer', null);
        },
        onFocus(event: FocusEvent) {
            if (isKeyboardFocus(event.currentTarget as HTMLElement)) {
                onHover?.('focus', lines);
            }
        },
        onBlur() {
            onHover?.('focus', null);
        },
    };
}

/**
A line chip: a button that reveals and highlights its line when `jump` is given, plain text otherwise.
*/
export function LineChip({line, jump}: {line: number; jump?: Jump}) {
    if (!jump) {
        return <span class='ref'>{`L${line}`}</span>;
    }

    // A <button> is already a focusable button: it needs no role or tabindex.
    const {role, tabIndex, ...props} = jumpProps(line, line, jump);
    return <button type='button' class='ref' {...props}>{`L${line}`}</button>;
}
