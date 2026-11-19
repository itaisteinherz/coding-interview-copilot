export type LineRange = {start: number; end: number};

// Cap on LCS table cells (Uint32, 4 bytes each: ~16 MB worst case).
const maxTableCells = 4_000_000;

/**
 Builds a mapper from 1-based inclusive line ranges of `reviewed` to the same
 lines in `current`. The diff is computed once; the mapper returns null when
 any line in the range changed or the mapped lines are not consecutive.
 */
export function makeLineMapper(reviewed: string, current: string): (start: number, end: number) => LineRange | null {
    const oldLines = reviewed.split('\n');
    const newLines = current.split('\n');
    const oldToNew = new Int32Array(oldLines.length).fill(-1);

    if (current !== '') {
        fillMapping(oldLines, newLines, oldToNew);
    }

    return (start, end) => {
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || start > end || end > oldLines.length) {
            return null;
        }

        const first = oldToNew[start - 1];
        if (first < 0) {
            return null;
        }

        for (let line = start; line <= end; line++) {
            if (oldToNew[line - 1] !== first + (line - start)) {
                return null;
            }
        }

        return {start: first + 1, end: first + 1 + (end - start)};
    };
}

/**
 Line-level LCS match between two line arrays: result[i] is the index in `newLines`
 of old line i, or -1 when it was deleted/changed. Large middles (over the table cap)
 match only their common prefix and suffix.
 */
export function matchLines(oldLines: string[], newLines: string[]): Int32Array {
    const oldToNew = new Int32Array(oldLines.length).fill(-1);
    fillMapping(oldLines, newLines, oldToNew);
    return oldToNew;
}

export function mapRange(reviewed: string, current: string, start: number, end: number): LineRange | null {
    return makeLineMapper(reviewed, current)(start, end);
}

function fillMapping(oldLines: string[], newLines: string[], oldToNew: Int32Array): void {
    let prefix = 0;
    const shortest = Math.min(oldLines.length, newLines.length);
    while (prefix < shortest && oldLines[prefix] === newLines[prefix]) {
        oldToNew[prefix] = prefix;
        prefix++;
    }

    let suffix = 0;
    while (
        suffix < shortest - prefix
        && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
    ) {
        oldToNew[oldLines.length - 1 - suffix] = newLines.length - 1 - suffix;
        suffix++;
    }

    const oldEnd = oldLines.length - suffix;
    const newEnd = newLines.length - suffix;
    const rows = oldEnd - prefix;
    const cols = newEnd - prefix;
    // The spec's "reviewed x current > 4,000,000" limit is applied to the middle
    // left after stripping the common prefix/suffix, since that is what the DP
    // allocates. Prefix and suffix lines are always mapped.
    if (rows === 0 || cols === 0 || (rows + 1) * (cols + 1) > maxTableCells) {
        return;
    }

    // Lcs[i][j] = LCS length of oldLines[prefix+i..oldEnd) and newLines[prefix+j..newEnd)
    const width = cols + 1;
    const lcs = new Uint32Array((rows + 1) * width);
    for (let i = rows - 1; i >= 0; i--) {
        for (let j = cols - 1; j >= 0; j--) {
            lcs[(i * width) + j] = oldLines[prefix + i] === newLines[prefix + j]
                ? lcs[((i + 1) * width) + j + 1] + 1
                : Math.max(lcs[((i + 1) * width) + j], lcs[(i * width) + j + 1]);
        }
    }

    let i = 0;
    let j = 0;
    while (i < rows && j < cols) {
        if (oldLines[prefix + i] === newLines[prefix + j]) {
            oldToNew[prefix + i] = prefix + j;
            i++;
            j++;
        } else if (lcs[((i + 1) * width) + j] >= lcs[(i * width) + j + 1]) {
            i++;
        } else {
            j++;
        }
    }
}
