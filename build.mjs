import {
    cpSync,
    mkdirSync,
    readFileSync,
    rmSync,
} from 'node:fs';
import {build} from 'esbuild';

// Page scripts keep readable identifiers: tests/readonly-guard.test.ts audits their shipped bundles by name.
const pageEntries = ['src/page/bridge.ts', 'src/content/relay.ts'];
const extensionEntries = [
    'src/background/service-worker.ts',
    'src/sidepanel/main.tsx',
    'src/options/main.ts',
    'src/history/main.ts',
];

const {version} = JSON.parse(readFileSync('package.json', 'utf8'));
// Lets a re-injected page script replace the one an extension update left running (src/shared/build.ts).
const buildId = `${version}+${Date.now()}`;

rmSync('dist', {recursive: true, force: true});
mkdirSync('dist', {recursive: true});

const options = {
    outdir: 'dist',
    outbase: '.',
    bundle: true,
    format: 'iife',
    target: 'chrome116',
    sourcemap: false,
    logLevel: 'info',
    define: {__CIC_BUILD__: JSON.stringify(buildId)},
};
await Promise.all([
    build({
        ...options, entryPoints: pageEntries, minifyWhitespace: true, minifySyntax: true,
    }),
    build({...options, entryPoints: extensionEntries, minify: true}),
]);

cpSync('static', 'dist', {recursive: true});
