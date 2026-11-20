type Holder = {build: string; stop: () => void};

const isHolder = (x: unknown): x is Holder => typeof x === 'object' && x !== null
    && typeof (x as Holder).build === 'string' && typeof (x as Holder).stop === 'function';

/**
 One instance per page: claims a non-enumerable property on `win` (not a DOM or editor mutation) holding
 this instance's build id and stop function. Returns a release function, or null to stay inert.

 - Same build already running (e.g. injected by the manifest and by dynamic registration): null.
 - An older build running (the extension was updated while the pad stayed open): it is stopped and this
   instance takes over, so the page runs the new code without a reload.
 - A holder that can't be stopped (a pre-0.1.2 bare marker): null; that pad needs one reload.
 */
export function claimOnce(win: object, key: string, build: string, stop: () => void): (() => void) | null {
    const record = win as Record<string, unknown>;
    if (Object.hasOwn(win, key)) {
        const current = record[key];
        if (!isHolder(current) || current.build === build) {
            return null;
        }

        try {
            current.stop();
        } catch {
            // Its extension context is gone (it can't reach the extension anyway): take over regardless.
        }
    }

    const holder: Holder = {build, stop};
    Object.defineProperty(win, key, {value: holder, configurable: true, enumerable: false});
    return () => {
        // Only free the key while it is still ours, not a newer instance's.
        if (record[key] === holder) {
            // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- releasing the caller-chosen key is the point
            delete record[key];
        }
    };
}
