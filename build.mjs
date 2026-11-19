import {cpSync, mkdirSync, rmSync} from 'node:fs';
import {build} from 'esbuild';

const entries = [
    'src/page/bridge',
    'src/content/relay',
    'src/background/service-worker',
    'src/sidepanel/main',
    'src/options/main',
    'src/history/main',
];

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
});

cpSync('static', 'dist', {recursive: true});
