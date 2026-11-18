/**
 Once-only guard: claims a non-enumerable marker property on `win` (not a DOM or editor
 mutation). Returns a release function, or null if another instance already holds it.
 Protects against a script being injected twice (e.g. manifest + dynamic registration).
 */
export function claimOnce(win: object, key: string): (() => void) | null {
    if (Object.hasOwn(win, key)) {
        return null;
    }

    Object.defineProperty(win, key, {value: true, configurable: true, enumerable: false});
    return () => {
    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- releasing the caller-chosen marker key is the point
        delete (win as Record<string, unknown>)[key];
    };
}
