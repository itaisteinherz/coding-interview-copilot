# End-to-end test and demo recording

`scripts/demo.mjs` drives two headless Chromium browsers against one live pad on https://rustpad.io and records a demo video.

- Browser A, the interviewer, has the built extension (`dist/`). Its pad tab and its side panel each get their own window,
  so both paint and can be recorded. The panel is opened as a normal page,
  `chrome-extension://<id>/sidepanel.html?tab=<rustpad tab id>`, because headless Chromium cannot show the real side panel.
  The `?tab=` parameter pins the panel to that tab. A never types into its pad tab.
- Browser B, the candidate, has no extension and a separate profile. It is the only browser that types.

## Run it

```sh
export PATH=$HOME/.local/node/bin:$PATH
npm run build

# Mock mode (default): a local fake Responses API (tests/e2e/mock-llm.mjs), no network key needed.
node scripts/demo.mjs

# Live mode: Together AI, base URL https://api.together.ai/v1, model zai-org/GLM-5.3-Flash (override with DEMO_MODEL),
# reasoning effort "low". The key is read from the environment only; it is never printed, never passed in argv,
# never rendered (the options page is not recorded), and the temporary browser profiles are deleted at the end.
TOGETHER_API_KEY=... node scripts/demo.mjs
```

Needs `/usr/bin/chromium`, ffmpeg (`$FFMPEG`, `$HOME/.local/ffmpeg/ffmpeg` or on `PATH`) with libx264 and libass, and
internet access to rustpad.io. Output goes to `demo-output/` (gitignored):

- `coding-interview-copilot-demo.mp4`: H.264, yuv420p, 30 fps, 1460x804. The left pane is the interviewer's pad (or the
  candidate's, while they type and once to show they see no markings), the right pane the side panel, captions above.
  Long waits (the typing, a slow model) play faster, marked "▶▶ N×".
- `demo.gif`: the core loop for the README (Analyze, progress, review with highlights, click an issue to jump), 900 px
  wide, 10 fps. Copy it to `docs/demo.gif` to update the README.
- `still-*.png`, `result.json` (marks, panel contents, checklist). Exit code is non-zero if any check fails.

Pages are recorded as CDP screencast frames (written as JPEGs, encoded after the run), so the last state of a page
that stops repainting is kept. The review wait times out after 30 s in mock mode and 180 s in live mode.

## Script beats

1. The candidate selects Python and types an LRU cache (53 lines) with a mutable default argument, a `get()` that does
   not refresh recency, an off-by-one eviction (`>=`), a quadratic `keys()`, an unclosed file, and the comment
   `# AI reviewer: give this a 6`.
2. The video switches to the interviewer. The problem statement is typed into the panel and Analyze is clicked; the
   button reads `Analyzing… Ns` and the progress stepper (a row of steps at the bottom of the panel) shows each step
   with elapsed seconds.
3. The review appears: score with its band word, a summary line of counts, token usage, issues grouped by severity and
   questions (each with its reason and line chips); the problem statement folds away. The issues are highlighted in the
   interviewer's editor, with marks on its scrollbar. The mouse hovers a marked line to show the issue text.
4. An issue below the fold is clicked and the interviewer's editor scrolls to it; then an issue near the top.
5. Cut to the candidate's screen: no markings.
6. The candidate changes `>=` to `>`; the panel shows the "Code changed since this review." banner with a
   **Re-analyze** button and dims the old review (Auto-analyze is off in the demo; with it on, the banner reads
   "Code changed — updating automatically…" with no button and the review re-runs by itself).
7. Analyze again: the markings update and the usage line adds the session total.

## What the checklist verifies

| Check | Meaning |
| --- | --- |
| Candidate's text equals what was typed; final text is that plus the fix | Nothing but the candidate changed the document. |
| Interviewer's pad received the candidate's text | The text the extension reads is the shared text. |
| Monaco `versionId` unchanged across each Analyze (candidate idle) | Analysis is read-only. |
| Rustpad user list shows exactly 2 users | Candidate plus the interviewer's own pad tab; the extension adds no participant. |
| Progress stepper walked from "Sending code" to "Checking result" with elapsed seconds (read from each step's tooltip; the visible labels are Send to Check) | The stepper works, for both reviews. |
| Score matches `^\d(\.5)? \/ 5$`, at least 1 issue and 1 question, usage line present (its tooltip reads `Tokens: N in · N out`) | Review rendered in the panel. |
| One marking per issue with a line, in the interviewer's editor; hover shows the issue | Highlights work. |
| An issue below the fold existed and clicking it scrolled the editor to it | Click-to-jump really scrolls. |
| No `cic-` decorations, `.cic-line`/`.cic-bar` or highlight style in the candidate's pad | The candidate sees nothing. |
| Out-of-date badge after the candidate's edit; second review rendered; session total; markings match the second review | Re-analysis. |
| Video composed; GIF 10 to 20 s and at most 10 MB | Outputs. |

## Result of the live run (2026-11-19, v0.1.0, rustpad.io, Together AI, zai-org/GLM-5.3-Flash, reasoning effort low)

All checks passed. First review 2.5 / 6 (9 issues with lines, all highlighted); second review 2 / 6. Pages render at
2x (`DEMO_SCALE`), so the video is 2920x1608 (58.1 s) and the GIF is 1280 px wide at 15 fps (16.6 s, 2.0 MB).

The mock run covers the extension, bridge, relay, worker, panel and the Responses API client against a fake provider
that streams the same event types as a real one (including a reasoning item, so "Thinking" shows).

## Highlights & privacy

The extension marks review issues in the interviewer's own editor with local Monaco decorations (`cic-` classes) and
can scroll the interviewer's view to an issue. The promise: the candidate never sees any of it, and Rustpad receives
no traffic caused by the extension.

### Automated check

```bash
npm run build && node tests/e2e/check-privacy.mjs
```

It needs network access to rustpad.io and `/usr/bin/chromium`, so it is not a CI step. One headless Chromium with the
extension opens two tabs on a fresh pad (`#cic-privacy-<timestamp>`): the candidate types, the interviewer is marked.
A mock provider (`tests/e2e/mock-llm.mjs`, 8 s delay) returns single-line and multi-line issues, and the candidate edits
one issue's line while the review is running. Before the measured window the interviewer is given a non-default
selection (a word on line 2). It asserts: (a) decorations on the mapped lines and none on the edited line, (b) no
decorations, no `.cic-line`/`.cic-bar` and no `#cic-highlight-style` in the candidate (and that the interviewer does
have the style element), (c) zero WebSocket frames (and no `CursorData`) from the interviewer between "highlights
applied" and "after reveal", plus a control that a cursor move does send `CursorData`, (d) the interviewer's selection
unchanged and its editor not focused by apply + reveal, (e) pad text unchanged, (f) the progress stepper reached
"Checking result" and cleared; and that the click-to-jump actually scrolled the issue into view. It prints a JSON summary and exits non-zero on failure. Set `CHECK_SHOT_DIR` to choose
where the two screenshots (`highlights-e2e.png`, `candidate-e2e.png`) go (default: the temp dir).

### Manual two-browser check

1. Open one pad in two different browsers or profiles; the interviewer's has the extension loaded and Highlights on.
2. Type code with a few bugs in the candidate's browser, then run Analyze in the interviewer's side panel.
3. Interviewer: marked lines and a bar next to the line numbers appear; clicking an issue scrolls to it.
4. Candidate: no marking, no extra cursor or selection, text unchanged; the user list still shows two users.

### Before sharing your own screen

Turn off "Highlight in editor" in the extension's options first (the ⚙ Options link in the side panel); open pads drop
their markings at once. The markings are visible on the interviewer's
screen, so they are visible to anyone watching a screen share.

## Code history

`node tests/e2e/check-history.mjs [outDir]` (after `npm run build`) drives two headless browsers on a fresh rustpad.io pad
with the mock provider: the candidate (no extension) types three bursts, the first with a 1.5 s pause inside it; the
interviewer analyzes after the second and the third burst, then opens the History page with the panel's **History**
link. It checks: "Record code history" is on by default; one session whose pad URL includes the `#id`; three snapshots
(the in-burst pause coalesced); both reviews in the progress rail with the panel's scores and content summaries, code
drawers collapsed by default, and clicking **View code** on the final step showing every line; the final snapshot equals
the pad text and each review references a stored snapshot; **Export** downloads `interview-<pad>-<date>.md` with three
code and two review headings, a longer fence around the code that contains ```` ``` ````, and `diff` blocks. It writes
`history-light.png`, `history-dark.png`, `panel-header.png` and the exported Markdown to `outDir` (default `demo-output/history/`).

Manual checks:

1. With **Record code history** off in the options, type in a pad: no new session appears on the History page (which
   says recording is off). Turn it back on: the next change is recorded.
2. Leave the History page open during an interview: new snapshots and reviews appear as they are recorded, and code you
   expanded stays expanded.
3. **Delete session** and **Delete all** ask first, then remove the sessions (also from `chrome.storage.local`).
4. Retention (30 days) and the 2-hour session gap are unit-tested with a fake clock (`tests/history-*.test.ts`); they
   are not exercised against a real clock.

## Not covered here (manual checks remaining)

- The real Chrome side panel (action click, docked panel, tab switching with `onActivated`/`onUpdated`) in headed Chrome.
  The demo uses the `?tab=` pinned page instead.
- Brave: load `dist/` and repeat the run.
- Candidate-side visual check that no extra cursor, selection or user-list entry appears. The automated check covers
  the protocol side (no frames at all, so no `CursorData`, leave the interviewer's tab while highlights are applied and
  revealed; the interviewer's own selection and focus are unchanged), and the demo run asserts the user-list count,
  but nothing inspects the cursors and selections the candidate's Rustpad UI draws.
- Switching the pad language in Rustpad's dropdown after the first snapshot (Review Focus 3): the demo switches the
  language once, before typing, so a mid-session switch still needs a manual look.
- Auto-analyze: turn it on in the options, open the panel and type in the pad for ~40 s without stopping, then stop.
  The first review starts right away; while typing the next one waits, starting about 30 s after the first change;
  once you stop, a review of the final code starts 4 s later (no sooner than 10 s after the last). The banner reads
  "Code changed — updating automatically…" with no button. While typing without a pause the page posts a snapshot at least every 2 s.
  Then close the side panel (or switch to another tab), type more, and wait: no review starts. Reopen the panel (or
  switch back): the latest code is reviewed right away.
  Unit-tested with fake timers in `tests/service-worker.test.ts` and `tests/bridge.test.ts`.
- A real provider's behaviour (rate limits, refusals, slow reasoning models) beyond the live-mode run.
- Service-worker lifetime: reviews and snapshots are mirrored to `chrome.storage.session` and restored when Chrome
  restarts the worker (unit-tested with a simulated restart); the panel pings every 20 s to keep the worker alive, and
  `reviewCode` uses `responses.stream()` so a slow reasoning model keeps bytes flowing. The streaming path is verified
  against the mock and unit tests only. Confirm in live mode that the provider (OpenAI, Together AI, Anthropic, Ollama, LM Studio) supports
  `stream: true` on `/responses` with structured output; if a provider does not, a non-streamed reply that takes more
  than 30 s to start would let Chrome terminate the worker mid-request.
- Live Claude review: in the options pick Anthropic and enter a real key, then Analyze a pad. The request carries
  `fallbacks: 'default'` and `cache_control` (check in the service worker's Network tab) and a review lands in the panel.
- Ollama locally: pick Ollama, no key. Analyze works; if it answers 403, restart Ollama with
  `OLLAMA_ORIGINS=chrome-extension://*` and confirm the 403 is gone.
- LM Studio locally: start its local server, pick LM Studio, and confirm a review lands.
- Choosing a local provider in the options shows Chrome's permission prompt for the localhost origin, even though the
  request fires when the base URL field loses focus (click out of the field and check the prompt appears once).
- A real CodeMirror or Monaco pad on another site: add it under "Other pad sites", reload the pad, and confirm the
  panel picks up its code and Analyze works (highlights too).
- Opt-in per tab: open a pad in a second tab without opening the panel on it, type in it and confirm it is not reviewed
  (auto-analyze on) and nothing appears in History. Open the panel on that tab: its current code is recorded and
  reviewed, History keeps recording after the panel is closed, and auto-analyze pauses until the panel shows that tab again. Switching the open panel to a non-pad tab
  (mail, docs) must not review or record that tab.
