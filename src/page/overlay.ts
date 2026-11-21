// The CodeMirror 6 highlight layer: the only elements the extension adds to a pad besides the <style>.
// It lives in the editor's scroller, next to the content DOM and never inside it: CodeMirror observes its
// content DOM and reads changes there back into the document, which would sync them to the candidate.

export type OverlayBox = {top: number; height: number; left: number; className: string};

/**
Draws `boxes` (px, in the scroller's content coordinates) in one absolutely positioned layer
appended to `scrollDOM`. `render([])` removes the layer.
*/
export function makeOverlay(scrollDOM: HTMLElement): {render(boxes: readonly OverlayBox[]): void} {
    let layer: HTMLElement | null = null;
    return {
        render(boxes) {
            if (boxes.length === 0) {
                layer?.remove();
                layer = null;
                return;
            }

            if (!layer) {
                layer = scrollDOM.ownerDocument.createElement('div');
                layer.className = 'cic-overlay';
                layer.setAttribute('aria-hidden', 'true');
                scrollDOM.append(layer);
            }

            while (layer.lastElementChild) {
                layer.lastElementChild.remove();
            }

            for (const {
                top, height, left, className,
            } of boxes) {
                const box = scrollDOM.ownerDocument.createElement('div');
                box.className = className;
                box.style.top = `${top}px`;
                box.style.height = `${height}px`;
                box.style.left = `${left}px`;
                layer.append(box);
            }
        },
    };
}
