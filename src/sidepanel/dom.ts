import {rangeText, type Jump} from './ui.js';

/**
DOM helpers shared by the panel's parts. Model text only ever goes in as text nodes.
*/
export function element<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (cls !== undefined && cls !== '') {
        node.className = cls;
    }

    if (text !== undefined) {
        node.textContent = text;
    }

    return node;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

export function svg(tag: string, attributes: Record<string, string | number>): SVGElement {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attributes)) {
        node.setAttribute(name, String(value));
    }

    return node;
}

/**
Model text with `backtick` spans as <code>; built with DOM nodes only, never parsed as HTML.
*/
export function richText<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string | undefined, text: string): HTMLElementTagNameMap[K] {
    const node = element(tag, cls);
    for (const [index, part] of text.split(/`(?<code>[^`]+)`/u).entries()) {
        if (index % 2 === 1) {
            node.append(element('code', undefined, part));
        } else if (part !== '') {
            node.append(part);
        }
    }

    return node;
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
Reports `start..end` to `onHover` while the pointer is over `node` or it has keyboard focus (null when that ends).
*/
function makeHovering(node: HTMLElement, start: number, end: number, onHover: NonNullable<Jump['onHover']>): void {
    const lines = {start, end};
    node.addEventListener('mouseenter', () => {
        onHover('pointer', lines);
    });
    node.addEventListener('mouseleave', () => {
        onHover('pointer', null);
    });
    node.addEventListener('focus', () => {
        if (isKeyboardFocus(node)) {
            onHover('focus', lines);
        }
    });
    node.addEventListener('blur', () => {
        onHover('focus', null);
    });
}

/**
Makes `node` reveal `start..end` in the editor on click, Enter or Space (Space doesn't scroll the panel),
and highlight it there while hovered or focused.
*/
export function makeRevealing(node: HTMLElement, start: number, end: number, {onReveal, onHover}: Jump): void {
    if (onHover) {
        makeHovering(node, start, end, onHover);
    }

    const reveal = () => {
        onReveal(start, end);
    };

    node.title = `Show ${rangeText(start, end)} in editor`;
    node.addEventListener('click', reveal);
    node.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') {
            return;
        }

        event.preventDefault();
        reveal();
    });
}

/**
A line chip: a button that reveals and highlights its line when `jump` is given, plain text otherwise.
*/
export function lineChip(line: number, jump?: Jump): HTMLElement {
    if (!jump) {
        return element('span', 'ref', `L${line}`);
    }

    const ref = element('button', 'ref', `L${line}`);
    ref.type = 'button';
    makeRevealing(ref, line, line, jump);
    return ref;
}
