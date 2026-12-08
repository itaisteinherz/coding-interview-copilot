import globals from 'globals';

/**
@type {import('xo').FlatXoConfig}
*/
const xoConfig = [
    {
        ignores: ['dist/**', 'demo-output/**', 'tests/e2e/fixtures/**'],
    },
    {
        space: 4,
        rules: {
            // The codebase deliberately uses `null` for "no value yet" in panel/tab state.
            '@typescript-eslint/no-restricted-types': 'off',
            'unicorn/no-null': 'off',
            // Adding `async` turns synchronous throws into rejections, which the code relies on.
            '@typescript-eslint/promise-function-async': 'off',
            // The page bridge talks to the real `window` (Monaco lives on it).
            'unicorn/prefer-global-this': 'off',
            // The jsdom test environment has no Element.getHTML/setHTML.
            'unicorn/prefer-dom-node-html-methods': 'off',
            // `void promise` is how fire-and-forget calls are marked as intentional.
            'no-void': ['error', {allowAsStatement: true}],
            // The tsconfig targets ES2022, where tsc rejects the `v` regex flag (TS1501); `u` is the strictest flag available.
            'require-unicode-regexp': ['error', {requireFlag: 'u'}],
            // The tsconfig lib is ES2022 (no Array#toSorted types) and the extension targets Chrome 116 (no Iterator#toArray).
            'unicorn/no-array-sort': 'off',
            'unicorn/prefer-iterator-to-array': 'off',
        },
    },
    {
    // A private, unpublished extension: the Node version is pinned in CI, not via `engines`.
        files: ['package.json'],
        rules: {
            'package-json/require-engines': 'off',
        },
    },
    {
    // Extension pages are never indexed or shared, so SEO/social meta tags don't apply.
        files: ['static/**/*.html'],
        rules: {
            '@html-eslint/require-meta-description': 'off',
            '@html-eslint/require-open-graph-protocol': 'off',
        },
    },
    {
    // Tests stub chrome.* and Monaco with loosely typed fakes.
        files: ['tests/**'],
        rules: {
            '@typescript-eslint/no-unsafe-assignment': 'off',
            '@typescript-eslint/no-unsafe-member-access': 'off',
            '@typescript-eslint/no-unsafe-argument': 'off',
            '@typescript-eslint/no-unsafe-call': 'off',
            '@typescript-eslint/no-unsafe-return': 'off',
            '@typescript-eslint/no-empty-function': 'off',
            '@typescript-eslint/naming-convention': 'off',
            // Tests install their chrome.* and fetch fakes on the global object.
            'unicorn/no-global-object-property-assignment': 'off',
        },
    },
    {
    // Node CLI scripts; functions passed to page.evaluate run in the browser.
        files: ['scripts/**', 'tests/e2e/**', 'build.mjs'],
        languageOptions: {
            globals: {...globals.node, ...globals.browser},
        },
        rules: {
            'n/prefer-global/process': 'off',
            'unicorn/no-process-exit': 'off',
            'unicorn/isolated-functions': 'off',
            'no-await-in-loop': 'off',
            camelcase: 'off',
        },
    },
];

export default xoConfig;
