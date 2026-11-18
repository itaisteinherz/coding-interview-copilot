# Spike: Monaco reachable on rustpad.io

Command (`scripts/spike-monaco.mjs`, headless Chromium 156 via puppeteer-core; types a snippet into a throwaway pad, then reads via `window.monaco`):

    node scripts/spike-monaco.mjs

Output:

    url: https://rustpad.io/#spike-jphvhmqp typed length: 36
    models: [["plaintext",36,38]]
    editors: 1
    typeof window.monaco: object
    window keys matching /monaco/i: ["monaco"]

Expressions evaluated in the page:

- `window.monaco?.editor.getModels().map(m => [m.getLanguageId(), m.getValue().length, m.getVersionId()])`
- `window.monaco?.editor.getEditors().length`

Conclusion: `window.monaco` is a global in the page's main world. One model whose length (36) matches the typed text, one editor. The read path (a MAIN-world content script reading `monaco.editor.getModels()` / `getEditors()`) is viable; no WebSocket fallback is needed. The extension only reads; typing in the spike simulates the candidate.
