export type Lines = {start: number; end: number};
export type HoverSource = 'pointer' | 'focus';

type Timers = {setTimeout: (fn: () => void, ms: number) => unknown; clearTimeout: (id: unknown) => void};

const isSameRange = (a: Lines | null, b: Lines | null) => a === b || (a !== null && b !== null && a.start === b.start && a.end === b.end);

export const HOVER_DELAY_MS = 60;

/**
Turns row enter/leave and focus/blur events into hover messages: the pointer wins over keyboard focus,
changes within `HOVER_DELAY_MS` coalesce (a sweep over many rows sends only where it stops), and
nothing is sent unless the shown range actually changes.
*/
export class HoverSender {
    private readonly wanted: Record<HoverSource, Lines | null> = {pointer: null, focus: null};
    private sent: Lines | null = null;
    private timer: unknown;

    constructor(private readonly send: (lines: Lines | null) => void, private readonly timers: Timers) {}

    private flush(): void {
        const next = this.wanted.pointer ?? this.wanted.focus;
        if (isSameRange(next, this.sent)) {
            return;
        }

        this.sent = next;
        this.send(next);
    }

    set(source: HoverSource, lines: Lines | null): void {
        this.wanted[source] = lines;
        this.timers.clearTimeout(this.timer);
        this.timer = this.timers.setTimeout(() => {
            this.flush();
        }, HOVER_DELAY_MS);
    }

    /**
  Forgets every hovered row (e.g. the review was replaced) and clears at once if one is shown.
  */
    reset(): void {
        this.timers.clearTimeout(this.timer);
        this.wanted.pointer = null;
        this.wanted.focus = null;
        this.flush();
    }
}
