import {defineConfig} from 'vitest/config';

const DOM_TESTS = [
    'tests/**/*.test.tsx',
    'tests/bridge.test.ts',
    'tests/codemirror.test.ts',
    'tests/history-page.test.ts',
    'tests/options-dom.test.ts',
    'tests/relay.test.ts',
];

export default defineConfig({
    test: {
        passWithNoTests: true,
        projects: [
            {
                test: {
                    name: 'node',
                    environment: 'node',
                    pool: 'vmForks',
                    include: ['tests/**/*.test.ts'],
                    exclude: DOM_TESTS,
                },
            },
            {
                test: {
                    name: 'dom',
                    environment: 'jsdom',
                    pool: 'vmForks',
                    include: DOM_TESTS,
                },
            },
        ],
    },
});
