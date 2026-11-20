import type {PanelState, Question} from '../shared/types.js';
import {element, lineChip, richText} from './dom.js';
import type {Jump} from './ui.js';
import {reviewNumber} from './view.js';

export type AskOptions = {
    jump?: Jump;
    onAsk?: (question: string, isAsked: boolean) => void;
};

function renderCard(q: Question, isAsked: boolean, isNew: boolean, options: AskOptions): HTMLElement {
    const li = element('li', isAsked ? 'qcard asked' : 'qcard');
    const label = element('label');
    const box = element('input');
    box.type = 'checkbox';
    box.checked = isAsked;
    box.dataset.question = q.question;
    box.addEventListener('change', () => {
        options.onAsk?.(q.question, box.checked);
    });
    const body = element('span', 'qbody');
    const text = richText('span', 'q', q.question);
    if (isNew) {
        text.append(element('span', 'st new', 'NEW'));
    }

    if (isAsked) {
        text.append(element('span', 'asked-tag', '· asked'));
    }

    body.append(text);
    if (q.why.trim() !== '') {
        body.append(richText('span', 'why', q.why));
    }

    label.append(box, body);
    li.append(label);
    const valid = (q.lines ?? []).filter(n => Number.isSafeInteger(n) && n >= 1);
    const lines = [...new Set(valid)].sort((a, b) => a - b);
    if (lines.length > 0) {
        const refs = element('div', 'refs');
        refs.append(...lines.map(line => lineChip(line, options.jump)));
        li.append(refs);
    }

    return li;
}

/**
The Ask tab: the shown review's questions as tick-off cards. Ticked cards move to the bottom, dimmed.
*/
export function renderAsk(root: HTMLElement, state: PanelState, options: AskOptions = {}): void {
    const {review} = state;
    if (!review) {
        root.replaceChildren(element('p', 'empty-state muted', 'Questions to ask the candidate appear here after the first review.'));
        return;
    }

    if (review.questions.length === 0) {
        root.replaceChildren(element('p', 'empty-state muted', `Review #${reviewNumber(state)} has no questions to ask.`));
        return;
    }

    const head = element('div', 'ask-head');
    const title = element('h2', 'section-title', 'Ask next ');
    title.append(element('span', 'from', `from #${reviewNumber(state)}`));
    const askedCount = review.questions.filter(q => state.asked.includes(q.question)).length;
    const counter = element('span', 'asked-count');
    counter.append(element('b', undefined, String(askedCount)), ` of ${review.questions.length} asked`);
    head.append(title, counter);

    // A review persisted before highlights existed has no reviewedCode: its line chips are plain text.
    const cardOptions = {...options, jump: typeof review.reviewedCode === 'string' ? options.jump : undefined};
    const cards = review.questions.map((q, index) => ({q, isNew: state.changes?.newQuestions[index] === true, isAsked: state.asked.includes(q.question)}));
    const ol = element('ol', 'qlist');
    // Not asked yet first, in the review's order; asked ones drop to the bottom.
    const ordered = [...cards].sort((x, y) => Number(x.isAsked) - Number(y.isAsked));
    ol.append(...ordered.map(card => renderCard(card.q, card.isAsked, card.isNew, cardOptions)));

    const hint = element('p', 'hint', 'Tick a card once you have asked it; it drops to the bottom.');
    if (state.changes) {
        hint.append(' ', element('span', 'st new', 'NEW'), ` means #${reviewNumber(state)} added it.`);
    }

    hint.append(' Ticks carry over to the next review when the question stays.');
    // A tick re-renders the list: keep keyboard focus on the same question's box.
    const focused = root.ownerDocument.activeElement;
    const focusedQuestion = focused instanceof HTMLInputElement && root.contains(focused) ? focused.dataset.question : undefined;
    root.replaceChildren(head, ol, hint);
    if (focusedQuestion !== undefined) {
        [...ol.querySelectorAll<HTMLInputElement>('input[type=checkbox]')].find(b => b.dataset.question === focusedQuestion)?.focus();
    }
}
