import type {BridgeMessage} from '../shared/types.js';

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
