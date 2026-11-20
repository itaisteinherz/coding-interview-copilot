// Replaced by build.mjs with "<version>+<build time>": a page script compares it to tell an older
// instance (left running by an extension update) from a duplicate injection of the same build.
// eslint-disable-next-line @typescript-eslint/naming-convention -- a build-time define, named so it can't clash
declare const __CIC_BUILD__: string | undefined;

export const BUILD_ID: string = typeof __CIC_BUILD__ === 'string' ? __CIC_BUILD__ : 'dev';
