/**
Match patterns the manifest's content_scripts already cover; keep in sync with static/manifest.json (tested).
*/
export const BUILTIN_MATCHES: readonly string[] = ['https://rustpad.io/*'];
export const isBuiltinPattern = (p: string) => BUILTIN_MATCHES.includes(p);

/**
"https://pad.acme.dev/x" -> "https://pad.acme.dev/*". Null for invalid, non-http(s) or wildcard hosts.
*/
export function toMatchPattern(input: string): string | null {
    let u: URL;
    try {
        u = new URL(input.trim());
    } catch {
        return null;
    }

    return (u.protocol !== 'https:' && u.protocol !== 'http:') || u.hostname === '' || u.hostname.includes('*') ? null : `${u.protocol}//${u.host}/*`;
}

/**
True when `url` is on a built-in pad site or one of the configured custom origins.
*/
export function isPadUrl(url: string, customOrigins: string[]): boolean {
    const pattern = toMatchPattern(url);
    return pattern !== null && (isBuiltinPattern(pattern) || customOrigins.some(o => toMatchPattern(o) === pattern));
}
