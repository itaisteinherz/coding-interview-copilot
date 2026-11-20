import {
    cpSync,
    mkdirSync,
    readFileSync,
    rmSync,
} from 'node:fs';
import {build} from 'esbuild';

const entries = [
    'src/page/bridge',
    'src/content/relay',
    'src/background/service-worker',
    'src/sidepanel/main',
    'src/options/main',
    'src/history/main',
];

const {version} = JSON.parse(readFileSync('package.json', 'utf8'));
// Lets a re-injected page script replace the one an extension update left running (src/shared/build.ts).
const buildId = `${version}+${Date.now()}`;

rmSync('dist', {recursive: true, force: true});
mkdirSync('dist', {recursive: true});

await build({
    entryPoints: entries.map(entry => `${entry}.ts`),
    outdir: 'dist',
    outbase: '.',
    bundle: true,
    format: 'iife',
    target: 'chrome116',
    sourcemap: false,
    logLevel: 'info',
    define: {__CIC_BUILD__: JSON.stringify(buildId)},
});

cpSync('static', 'dist', {recursive: true});
