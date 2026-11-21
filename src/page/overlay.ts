// The CodeMirror 6 highlight layer: the only elements the extension adds to a pad besides the <style>.
// It lives in the editor's scroller, next to the content DOM and never inside it: CodeMirror observes its
// content DOM and reads changes there back into the document, which would sync them to the candidate.
// This is the one place that holds the scroller as an element; codemirror.ts only sees ScrollerLike.

export type OverlayBox = {top: number; height: number; left: number; className: string};

/**
The CodeMirror 6 scroller (`view.scrollDOM`) as the adapter may use it: scroll position and size, no DOM.
*/
export type ScrollerLike = {
    scrollTop: number;
    readonly clientHeight: number;
    getBoundingClientRect(): {readonly top: number};
};

/**
Draws the boxes `layout()` returns (px, in the scroller's content coordinates) in one absolutely positioned
layer appended to the scroller, and draws them again when the scroller resizes. No boxes removes the layer.
*/
export function makeOverlay(scrollDOM: ScrollerLike): {render(layout: () => readonly OverlayBox[]): void} {
    const scroller = scrollDOM as unknown as HTMLElement;
    let layer: HTMLElement | null = null;
    let resize: ResizeObserver | null = null;
    let current: () => readonly OverlayBox[] = () => [];
    const draw = () => {
        const boxes = current();
        if (boxes.length === 0) {
            resize?.disconnect();
            resize = null;
            layer?.remove();
            layer = null;
            return;
        }

        if (!layer) {
            layer = scroller.ownerDocument.createElement('div');
            layer.className = 'cic-overlay';
            scroller.append(layer);
        }

        if (!resize) {
            resize = new ResizeObserver(draw);
            resize.observe(scroller);
        }

        while (layer.lastElementChild) {
            layer.lastElementChild.remove();
        }

        for (const {
            top, height, left, className,
        } of boxes) {
            const box = scroller.ownerDocument.createElement('div');
            box.className = className;
            box.style.top = `${top}px`;
            box.style.height = `${height}px`;
            box.style.left = `${left}px`;
            layer.append(box);
        }
    };

    return {
        render(layout) {
            current = layout;
            draw();
        },
    };
}
