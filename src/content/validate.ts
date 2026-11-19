import type {BridgeMessage, WorkerToTab} from '../shared/types.js';
import {isLineNumber, sanitizeHighlightItems} from '../shared/highlights.js';

/**
Runtime check for messages posted by the MAIN-world bridge (untrusted page input).
*/
export function isBridgeMessage(x: unknown): x is BridgeMessage {
    if (typeof x !== 'object' || x === null) {
        return false;
    }

    const m = x as Record<string, unknown>;
    if (m.source !== 'coding-interview-copilot-bridge') {
        return false;
    }

    if (m.type === 'no-editor') {
        return true;
    }

    if (m.type !== 'snapshot') {
        return false;
    }

    const s = m.snapshot as Record<string, unknown> | null | undefined;
    return (
        typeof s === 'object'
        && s !== null
        && typeof s.code === 'string'
        && typeof s.language === 'string'
        && typeof s.versionId === 'number'
        && Number.isFinite(s.versionId)
        && typeof s.capturedAt === 'number'
        && Number.isFinite(s.capturedAt)
    );
}

/**
Runtime check for messages from the service worker. The worker is trusted, but the relay
re-validates before posting into the page; highlight items are rebuilt by `sanitizeHighlightItems`.
*/
export function isWorkerToTab(x: unknown): x is WorkerToTab {
    if (typeof x !== 'object' || x === null) {
        return false;
    }

    const m = x as Record<string, unknown>;
    if (!Number.isFinite(m.reviewedAt)) {
        return false;
    }

    if (m.kind === 'reveal') {
        return isLineNumber(m.start) && isLineNumber(m.end) && m.end >= m.start;
    }

    if (m.kind === 'hover') {
        return m.start === null || (isLineNumber(m.start) && isLineNumber(m.end) && m.end >= m.start);
    }

    const hasCode = typeof m.reviewedCode === 'string';
    return m.kind === 'highlights' && hasCode && sanitizeHighlightItems(m.items) !== null;
}
