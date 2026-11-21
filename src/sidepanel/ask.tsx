import type {Pack} from '../shared/pack.js';
import type {PanelState, Question} from '../shared/types.js';
import {LineChip, RichText, type Jump} from './ui.js';
import {reviewNumber} from './view.js';

type CardProps = {
    q: Question;
    isAsked: boolean;
    isNew: boolean;
    jump?: Jump;
    onAsk(question: string, isAsked: boolean): void;
};

function QuestionCard({q, isAsked, isNew, jump, onAsk}: CardProps) {
    const valid = (q.lines ?? []).filter(n => Number.isSafeInteger(n) && n >= 1);
    const lines = [...new Set(valid)].sort((a, b) => a - b);
    return (
        <li class={isAsked ? 'qcard asked' : 'qcard'}>
            <label>
                <input
                    type='checkbox'
                    checked={isAsked}
                    data-question={q.question}
                    onChange={event => {
                        onAsk(q.question, event.currentTarget.checked);
                    }}
                />
                <span class='qbody'>
                    <RichText class='q' text={q.question}>
                        {isNew && <span class='st new'>NEW</span>}
                        {isAsked && <span class='asked-tag'>· asked</span>}
                    </RichText>
                    {q.why.trim() !== '' && <RichText class='why' text={q.why}/>}
                </span>
            </label>
            {lines.length > 0 && (
                <div class='refs'>
                    {lines.map(line => <LineChip line={line} jump={jump}/>)}
                </div>
            )}
        </li>
    );
}

type AskTabProps = {
    state: PanelState;
    jump: Jump;
    onAsk(question: string, isAsked: boolean): void;
};

/**
The selected pack's hints (each collapsed until opened) and its prepared questions, as text.
*/
function PackSection({pack}: {pack: Pack}) {
    return (
        <section class='pack'>
            <h2 class='section-title'>From the question pack <span class='from'>{pack.title}</span></h2>
            {pack.hints.map((hint, index) => (
                <details class='pack-hint'>
                    <summary>{`Hint ${index + 1}`}</summary>
                    <RichText as='p' text={hint}/>
                </details>
            ))}
            {pack.questions.length > 0 && (
                <>
                    <h3 id='pack-questions-title' class='section-title pack-caption'>Questions</h3>
                    <ul class='pack-questions' aria-labelledby='pack-questions-title'>
                        {pack.questions.map(q => <li><RichText text={q}/></li>)}
                    </ul>
                </>
            )}
        </section>
    );
}

/**
The Ask tab: the shown review's questions as tick-off cards, then the selected question pack's hints and questions.
*/
export function AskTab({state, jump, onAsk}: AskTabProps) {
    return (
        <>
            <ReviewQuestions state={state} jump={jump} onAsk={onAsk}/>
            {/* Keyed by pack, so another pack's hints start collapsed. */}
            {state.pack && <PackSection key={state.pack.id} pack={state.pack}/>}
        </>
    );
}

/**
The shown review's questions as tick-off cards. Ticked cards move to the bottom, dimmed.
*/
function ReviewQuestions({state, jump, onAsk}: AskTabProps) {
    const {review} = state;
    if (!review) {
        return <p class='empty-state muted'>Questions to ask the candidate appear here after the first review.</p>;
    }

    const n = reviewNumber(state);
    if (review.questions.length === 0) {
        return <p class='empty-state muted'>{`Review #${n} has no questions to ask.`}</p>;
    }

    // A review persisted before highlights existed has no reviewedCode: its line chips are plain text.
    const chipJump = typeof review.reviewedCode === 'string' ? jump : undefined;
    const cards = review.questions.map((q, index) => ({q, isNew: state.changes?.newQuestions[index] === true, isAsked: state.asked.includes(q.question)}));
    // Not asked yet first, in the review's order; asked ones drop to the bottom.
    const ordered = [...cards].sort((x, y) => Number(x.isAsked) - Number(y.isAsked));
    return (
        <>
            <div class='ask-head'>
                <h2 class='section-title'>Ask next <span class='from'>{`from #${n}`}</span></h2>
                <span class='asked-count'><b>{String(cards.filter(card => card.isAsked).length)}</b>{` of ${cards.length} asked`}</span>
            </div>
            <ol class='qlist'>
                {ordered.map(card => <QuestionCard key={card.q.question} {...card} jump={chipJump} onAsk={onAsk}/>)}
            </ol>
            <p class='hint'>
                Tick a card once you have asked it; it drops to the bottom.
                {state.changes && <> <span class='st new'>NEW</span>{` means #${n} added it.`}</>}
                {' Ticks carry over to the next review when the question stays.'}
            </p>
        </>
    );
}
