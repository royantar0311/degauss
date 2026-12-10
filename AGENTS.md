# AGENTS.md

Notes for coding agents working on this repository. The README covers what the extension does for a
user; this file covers what you need to change it safely.

## What this is

**Degauss** (it started out as PR Deslop; the folder still has that name) is a personal Chrome
Manifest V3 extension for GitHub pull requests:

- on **Files changed** it hides test files from the file tree and the diffs, with a summary panel,
  a viewed counter that ignores tests, optional auto-mark as Viewed, and handling for GitHub's
  single file mode;
- on the **Conversation / Overview** tab it adds a collapse bar to long PR descriptions;
- on **every PR tab** it adds a one-click Approve button (a pixel lightning bolt) that drives
  GitHub's own review dialog.

Plain JavaScript, no build step, no bundler, no framework. The folder Chrome loads is
`extension/` (Load unpacked). The repository is `royantar0311/degauss` on GitHub, a SHA-256
repository (GitHub rejects SHA-1 pushes to it). Commit with the repo's configured identity
(the GitHub noreply address); push only when asked.

## Layout

| Path | What it is |
| --- | --- |
| `extension/manifest.json` | MV3 manifest. Permissions: `storage` only. |
| `extension/src/patterns.js` | `globalThis.PRDeslop`: `DEFAULT_SETTINGS`, `DEFAULT_PATTERNS`, the glob matcher. Loaded first by every page. |
| `extension/src/icon.js` | `globalThis.PRDeslopIcon`: the 16×16 pixel CRT (`GRID` + `COLORS`) and `draw()`, which turns any pixel grid into inline SVG. |
| `extension/src/content.js` | Test hiding on Files changed pages: stylesheet, summary banner, viewed counter, single file mode, popup messages. |
| `extension/src/description.js` | Collapse bar for long PR descriptions. Independent of the global on/off switch. |
| `extension/src/approve.js` | The ⚡ Approve button on every PR tab (its own `approveButton` setting; independent of the global switch). Draws the pixel bolt. |
| `extension/src/content.css` | Everything injected into GitHub. |
| `extension/src/popup.*`, `options.*`, `ui.css` | Toolbar popup and options page. |
| `extension/icons/` | Toolbar icons, generated: `node scripts/make-icons.mjs` after editing `icon.js`. |
| `test/` | Node + Playwright suites (see below). `test/fixtures/*.html` are stand-ins for GitHub's signed-in React pages. |
| `docs/` | README screenshots. Rewritten by the test runs, except `options.png`, which is taken by hand. |
| `bench/` | Performance: `run.mjs` (with vs without the extension, from Chrome's trace), `profile.mjs` (where the extension's time goes), `fixture.mjs` (a synthetic 1,000-file React PR). |

## Commands

```bash
bun install            # Playwright, pinned
bun run test           # unit, fixture, description, approve, smoke (a few minutes; run it in the background)
bun run test:unit      # glob matcher only, instant
bun run test:fixture   # extension against test/fixtures/new-ui.html
bun run test:description
bun run test:approve   # Approve button against test/fixtures/review.html
bun run test:smoke     # live github.com, classic page, signed out
node scripts/make-icons.mjs
bun run bench          # with vs without the extension; --runs N, --only big-pr,live-classic, --files N
bun run bench:profile  # CPU profile charged to the extension's functions; --url <github url>
```

`HEADED=1` shows the browser. `test:description` and `test:smoke` load real public PRs on
github.com (vercel/next.js), so they need the network and can break if those PRs change.

Playwright is pinned to `1.64` to match the Chromium build in the local Playwright cache. Don't
bump it unless you also install the matching browser. Tests use `channel: 'chromium'` because the
headless shell can't load extensions.

## Rules that aren't obvious from the code

**Names.** The visible name is Degauss, but every internal id keeps the old prefix: CSS classes
`deslop-*`, attributes `data-deslop*`, storage keys and message types `pr-deslop:*`, globals
`PRDeslop*`. Don't rename them: that would drop people's saved settings and per-PR state.

**Look.** Only our own blocks are retro (ink borders, hard offset shadows, rainbow stripe,
monospace caps): the summary panel above the file tree, the single file mode "Test file hidden"
screen, the description bar with its floating Collapse button, and the floating ⚡ Approve button
(the Collapse button stacks above it). Anything that sits inside
GitHub's own UI, such as the viewed counter, uses GitHub's look. The popup and options page stay
plain and GitHub-like. This is the owner's explicit preference.

**Nothing leaves the browser.** No network requests, no CDNs, no remote images or fonts, no
analytics. Bundle assets in `extension/` instead. (A file-type icon pack was discussed and
deferred; if it comes back, bundle a trimmed set and don't load from a CDN.) The Approve button
fits this: it clicks GitHub's own review dialog, and GitHub's page code sends the review with its
own CSRF token and permission checks. Don't replace that with our own requests to GitHub's
endpoints or the REST API: that means network code and a stored token.

**Two GitHub UIs.** Support both:

- *Classic* (server-rendered, what you get signed out): `<file-tree>` with
  `li[data-tree-entry-type]` rows; diffs in `copilot-diff-entry[data-file-path]` around
  `.file[id="diff-<sha>"]`.
- *New React page* (signed in): tree items are `li[role="treeitem"]` whose `id` is the full path;
  diffs are `div[role="region"][id="diff-<sha>"]` inside a `PullRequestDiffsList-module__diffEntry`
  wrapper; Viewed is a `button[aria-pressed]`. The Overview tab wraps the whole page in
  `#diff-comparison-viewer-container`, and the description is the `.markdown-body` inside the
  `<section aria-labelledby>` whose label reads "Description". Files changed is `/pull/<n>/changes`.
  Every PR tab has GitHub's review button in the header, `button[class*="ReviewMenuButton"]`
  ("Submit comments"). It opens a `[role="dialog"]` around `h1#anchored-review-title` ("Finish
  your comments") with a textarea, `input[name="reviewEvent"]` radios valued `comment`, `approve`
  and `request changes` (disabled, with an `aria-describedby` hint, when you can't use them), and
  Cancel plus `button[class*="SubmitReviewButton"]`. The Approve button only works on this UI;
  signed out (classic) there's no review button, so it doesn't show.
- GitHub's own file filter (the button next to "Filter files…" on the new page) has a checkbox per
  file extension and **Viewed files**. Unticking one takes those files out of both the tree and the
  diff list and writes `?file-filters[]=.ts` / `?show-viewed-files=false` to the URL (the path
  doesn't change, so page state isn't reset); GitHub's "X / Y viewed" keeps counting every file.
  Collapsing a folder takes its rows out of the tree too (Primer's TreeView doesn't render a
  collapsed folder's children), but not its diffs. So "not in the tree" alone doesn't mean
  filtered: `shownByGitHub()` also accepts a file whose diff is rendered or whose nearest folder
  row is collapsed. The summary, the popup's count and the counter's `· N tests hidden` count only
  tests GitHub still shows; the stylesheet keeps rules for every test seen, so filtered tests come
  back already hidden.

Automated tests can't sign in, so the React page is covered by the fixtures. When GitHub changes
its markup, copy the real markup into the fixture first, make the test fail, then fix the code.

**How hiding works, and what to keep.**

- Diff ids are `diff-<sha256(path)>`. Line-number cells also start with `diff-<sha>`, so match
  exactly 64 hex characters.
- Hashes come from `crypto.subtle`, which is async. The path→hash maps are global caches and are
  never reset on navigation; resetting them caused a flash of test files after soft navigation.
- Hide with the single injected stylesheet (rules keyed on ids) plus `data-deslop-hide` marks.
  Don't remove or move GitHub's nodes: React re-renders them.
- Every node we create carries `data-deslop`. The MutationObservers skip those, so a new injected
  element without it can cause an update loop.
- The Approve button lives outside `content.js`'s bookkeeping, so it changes in ways that observer
  never records: it is inserted or removed whole (an own root), its label is a Text node changed
  through `.data` (no `characterData` in `OBSERVE`), and its state is `data-state`, which isn't in
  `attributeFilter`. Don't toggle `hidden` or `disabled` on it: those are in the filter.
- Content scripts match all of `https://github.com/*` at `document_start`, because GitHub
  navigates without page loads. Each script watches the URL (a 400 ms poll plus turbo/popstate
  events) and does nothing off its pages.

**Tests.**

- Visible text is uppercased by CSS, so assertions on visible text are case-insensitive.
- Use `waitFor` rather than an immediate `check` for anything that depends on hashing or a
  re-render.
- When you chain the suites in a shell, check the real exit code. Piping into `grep` hides
  failures.

**Performance.** GitHub's big PR pages are 100k+ elements and mutate constantly while loading,
so the content script has rules that keep it cheap. Run `bun run bench` before and after any change
to `content.js` and compare.

- Never search the whole document in a pass. The file tree and diff sections are cached; new
  sections come from the MutationObserver's added nodes (with a full scan at most every 2 s as a
  safety net); per-element facts live in WeakMaps; our own elements are held by reference.
- The observer callback must stay O(1) per record: it runs for every element while GitHub's HTML
  is parsed. Our own DOM changes happen inside `run()`, and `process()` drops their records with
  `takeRecords()`, so the callback never checks whether a change is ours.
- Don't read layout or computed style in a pass (`getClientRects`, `getComputedStyle`,
  `checkVisibility`, `offsetHeight`): each one forces a style recalculation of the half-loaded
  page. Tree visibility comes from a ResizeObserver; summary placement runs there or in
  `requestAnimationFrame`.
- Injected CSS selectors must be keyed on an id or a class (`li#…`, `.class:has(> #diff-…)`).
  Attribute-only selectors such as `[class*="…"]` are tried on every element on every restyle.

**Settings.** A new option needs a default in `DEFAULT_SETTINGS` (`patterns.js`), a control on the
options page, and a line in the README's Settings section. Scripts read `chrome.storage.sync` with
the defaults and listen to `storage.onChanged`.

## Not verified automatically

On the signed-in React Files changed page, three things have only been checked against the fixture,
not live:

- the viewed counter widget lookup;
- the single file mode Previous/Next buttons;
- hiding the diff wrappers.

The Overview description bar has been checked live. The Approve button's review dialog markup was
copied from the live signed-in page (2026-12-10), but the full approve (Approve radio → Submit →
dialog closes) has only run against `test/fixtures/review.html`: the account used for checking
can't approve the public PRs it was checked on. Say what you couldn't check when you hand work
back.
