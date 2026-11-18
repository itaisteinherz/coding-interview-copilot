/**
 * Once-only guard: claims a non-enumerable marker property on `win` (not a DOM or editor
 * mutation). Returns a release function, or null if another instance already holds it.
 * Protects against a script being injected twice (e.g. manifest + dynamic registration).
 */
export function claimOnce(win: object, key: string): (() => void) | null {
  if (Object.prototype.hasOwnProperty.call(win, key)) return null;
  Object.defineProperty(win, key, { value: true, configurable: true, enumerable: false });
  return () => {
    delete (win as Record<string, unknown>)[key];
  };
}
