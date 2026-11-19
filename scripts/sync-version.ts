/**
Keeps static/manifest.json's version equal to package.json's.

Runs as the npm `version` lifecycle script, so `npm version patch|minor|major` bumps both files,
commits them and creates the matching `vX.Y.Z` tag. With `--check <tag>` it only verifies that the
tag, package.json and the manifest agree (the release workflow uses this).
*/
import {readFileSync, writeFileSync} from 'node:fs';
import process from 'node:process';

const MANIFEST = 'static/manifest.json';

const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as {version: string};

const packageVersion = readJson('package.json').version;
const manifest = readJson(MANIFEST);

if (process.argv[2] === '--check') {
    const tag = process.argv[3] ?? '';
    const problems = [
        tag === `v${packageVersion}` ? '' : `tag ${tag} does not match package.json version ${packageVersion}`,
        manifest.version === packageVersion ? '' : `manifest.json version ${manifest.version} does not match package.json version ${packageVersion}`,
    ].filter(problem => problem !== '');

    if (problems.length > 0) {
        console.error(problems.join('\n'));
        process.exit(1);
    }

    console.log(`version ${packageVersion} matches ${tag}`);
} else if (manifest.version !== packageVersion) {
    // Replace only the version value, so the manifest keeps its formatting.
    const text = readFileSync(MANIFEST, 'utf8').replace(/(?<key>"version"\s*:\s*)"[^"]*"/u, (_match, key: string) => `${key}"${packageVersion}"`);
    writeFileSync(MANIFEST, text);
    console.log(`${MANIFEST} -> ${packageVersion}`);
}
