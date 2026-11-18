/**
Does nothing. Used where a callback is intentionally inert: a stop function for an instance that never
started, or a `.catch()` that swallows a best-effort rejection.
*/
export function noop(): void {
    // Intentionally empty
}
