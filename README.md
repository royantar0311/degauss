# <img src="extension/icons/icon128.png" width="40" height="40" alt="" align="top" /> Degauss

A small Chrome extension that clears the noise off GitHub pull request reviews: on a PR's
**Files changed** page it hides test files, so you read the code first; it collapses long PR
descriptions; and it puts a one-click ⚡ Approve button on every tab of a PR.

The name comes from the degauss button on old CRT monitors, which cleared the wobble and colour
blotches off the screen with a satisfying *thunk*. (It started out as PR Deslop; the repository
folder still has that name.)

![Classic Files changed page with the test file hidden](docs/classic-hidden.png)

- **Test files are hidden by default**: gone from the file tree (folders that only held tests go too)
  and from the diffs.
- **A summary above the file tree**: a small retro panel with a pixel CRT, `3 TEST FILES HIDDEN`
  and a **Show** button. It stays put while the file list scrolls. **Show** brings the tests back
  for this PR in this tab (it survives a reload); **Hide** puts them away again. It only counts the
  tests Degauss is hiding itself: a test that GitHub's own filter menu has already taken off the
  page (**Viewed files** unticked, or its file extension unticked) isn't counted, and once nothing
  is left for Degauss to hide the panel goes away.
- **Toolbar popup**: the same Show/Hide for the current page, plus a global on/off switch.
- **Viewed counter**: GitHub's `X / Y files viewed` can't reach 100% while tests are hidden, so it is
  replaced with one that counts only the files you can see, plus `· N tests hidden`. Hover it for
  GitHub's own numbers. When GitHub's filters have already hidden every test, GitHub's own counter
  is left as it is. Hidden test files are not marked Viewed on GitHub unless you turn that on.
- **Single file mode** (GitHub's new Files changed page shows one file at a time on big PRs, with
  Previous/Next file buttons): landing on a hidden test file skips on to the next non-test file in
  the direction you were going. If there is none in that direction you get a retro
  "Test file hidden" screen with **Show test files** and **Skip** buttons instead of a blank page.
- **Configurable patterns** on the options page.
- **Long PR descriptions start collapsed**: on the Conversation / Overview tab, a long description
  shows as a short faded preview under a retro `▶ DESCRIPTION · 908 WORDS · EXPAND` bar. Click the
  bar or the preview to read it all; expanding or collapsing is remembered for that PR. While you
  read deep inside an expanded description, a **Collapse description** button floats in the
  corner, so you don't have to scroll back up. Descriptions shorter than about a screenful are left
  alone. To have long descriptions start expanded instead, untick **Start long descriptions
  collapsed** in the options.

![Collapsed description on the Conversation tab](docs/description-classic.png)

- **One-click Approve**: a retro lightning-bolt `⚡ APPROVE` button sits in the bottom-right corner
  of every tab of a PR (Overview, Commits, Checks, Files changed), instead of GitHub's three clicks
  (Submit comments → Approve → Submit). A click charges it for a second: a rainbow bar fills up and
  the button reads `CANCEL`, in case you didn't mean it. Then it approves with no comment and turns
  green: `APPROVED`. It works GitHub's own review box behind the scenes, so GitHub's rules apply:
  if you can't approve (your own PR, no write access) it says `CAN'T APPROVE`, and hovering shows
  GitHub's reason. If you've typed a note in the review box, it selects Approve and leaves the box
  open for you to read and submit (`CHECK NOTE`). Signed in, on GitHub's new PR pages only.

  ![Approve button](docs/approve-idle.png) ![Charging, click to cancel](docs/approve-charging.png) ![Approved](docs/approve-done.png)

Works on both GitHub pages: the classic server-rendered one and the new React one (signed in), on
`/pull/<n>/files` and `/pull/<n>/changes`, including commit ranges (`/files/<sha>..<sha>`), and
when you get there by clicking around inside GitHub rather than loading the URL.

## Install

1. Get this folder onto your machine (clone it, or use it where it is).
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and pick the **`extension`** folder inside this repository
   (`pr-deslop/extension`, the one with `manifest.json`).
5. Optional: click the puzzle-piece icon in the toolbar and pin **Degauss**.

After pulling changes, click the reload arrow on the Degauss card in `chrome://extensions`, then
reload the GitHub tab.

## Settings

Right-click the toolbar icon → **Options**, or use the link in the popup.

### Test file patterns

One glob per line; lines starting with `#` are comments. Defaults:

```
*.spec.ts
*.spec.tsx
*.test.ts
*.test.tsx
```

| Pattern | Matches |
| --- | --- |
| `*.test.ts` | No `/`: matched against the file name, in any folder |
| `**/__snapshots__/**` | `**` spans any number of folders: every file under any `__snapshots__` folder |
| `test/**` | Has a `/`: matched from the repository root |
| `e2e/*.ts` | `*` and `?` never cross a `/`: `e2e/login.ts` but not `e2e/a/login.ts` |
| `*.{spec,test}.{ts,tsx}` | `{a,b}` matches either |

The options page has a box to try a path against your patterns.

### Other options

- **Hide test files**: the global switch (also in the popup).
- **Replace GitHub's "files viewed" counter**: on by default.
- **Mark hidden test files as Viewed on GitHub**: off by default. When on, Degauss clicks GitHub's
  Viewed toggle for hidden test files that are loaded on the page. This changes your review state on
  GitHub. In single file mode only test files GitHub has rendered can be marked.
- **Single file mode**: skip hidden test files (default), or stop on them with a notice.
- **Pull request description**: the collapse bar (on by default), and whether long descriptions
  start collapsed (on by default).
- **One-click Approve button**: on by default.

## How it works

- Each file's diff on GitHub has the id `diff-<sha256 of the file path>`. Degauss reads file paths
  from the file tree (classic: `data-filterable-item-text`; new page: the tree item ids, which are the
  paths), from `data-file-path`/`data-tagsearch-path` on classic diffs, and, when there is no tree,
  from the diff headers (a candidate path only counts if its SHA-256 equals the diff's id, so display
  text like `old → new` renames is handled safely).
- Hiding is one injected stylesheet with rules keyed on those ids, so it survives React re-rendering
  the page. A debounced `MutationObserver` keeps it, the summary, the counter and the single-file
  notice in step as GitHub loads more diffs or you navigate.
- The content script is registered for all of `github.com` because GitHub navigates without page
  loads (e.g. from the PR list to Files changed); everywhere else it only watches the URL.
- The description bar looks for the description's markdown: on the new React Overview tab, the
  `.markdown-body` inside the `<section>` labelled "Description"; on the classic page,
  `[id^="pullrequest-"] .js-comment-body`; else the first top-level `.markdown-body` outside file
  diffs. It inserts itself right above it.
- The Approve button finds GitHub's review button in the PR header (`button[class*="ReviewMenuButton"]`)
  a few times after each navigation, and only shows when it's there. On click it opens GitHub's
  review dialog hidden (a short-lived `MutationObserver` sets `opacity: 0` before the dialog
  paints), picks the `Approve` radio and clicks GitHub's Submit button, then waits for the dialog
  to close. If anything doesn't go to plan it shows the dialog so you can see where it stopped.
- Permissions: `storage` (your settings, and which PR descriptions you collapsed) only. Degauss
  sends nothing anywhere itself; an approval goes through GitHub's own page code.

## Performance

GitHub's big pull request pages are slow on their own, so the extension is built to add as little
as possible. On a synthetic 1,000-file PR the page does *less* main-thread work with it than without
(hidden test files skip layout). On a live 175-file PR it adds about 4%; the extension's own
code is about 35 ms in total. Elsewhere on GitHub it doesn't watch the page at all. `bun run bench` measures this
(see Development).

GitHub changes its markup now and then. If something stops being hidden, the selectors live at the
top of [`extension/src/content.js`](extension/src/content.js).

## Development

```bash
bun install          # Playwright, for the tests
bun run test         # all the suites below
```

- `bun run test:unit`: the glob matcher.
- `bun run test:fixture`: loads the extension in Chromium and runs it against
  [`test/fixtures/new-ui.html`](test/fixtures/new-ui.html), a stand-in for the signed-in React page
  (tree ids, diff regions and wrappers, Viewed buttons, the progress widget, React-style re-renders,
  single file mode with Previous/Next buttons). It is served at a `github.com` URL through Playwright
  routing.
- `bun run test:description`: the description collapse bar, against
  [`test/fixtures/overview.html`](test/fixtures/overview.html) (the React Overview tab's markup) and a
  live PR with
  a long description ([vercel/next.js#102674](https://github.com/vercel/next.js/pull/102674)).
- `bun run test:smoke`: loads the extension against a live PR on the classic page (signed out:
  [vercel/next.js#102895](https://github.com/vercel/next.js/pull/102895/files)) and checks hide, Show,
  Hide, reload and soft navigation. Writes `docs/classic-*.png`.

- `bun run bench`: loads the same pages with and without the extension and compares main-thread
  time, style recalculation, layout and the extension's own script time, from Chrome's trace. The
  pages are a synthetic 1,000-file PR in the React page's shape (diffs loading progressively, then
  Viewed toggles), the same page at a URL the extension ignores, and a live 175-file PR on the
  classic page. `bun run bench:profile` shows which of the extension's functions the time goes to.

Set `HEADED=1` to watch a run. The pixel CRT lives in
[`extension/src/icon.js`](extension/src/icon.js); `scripts/make-icons.mjs` redraws the toolbar icons
from it.

| Classic page, tests shown | New page (fixture), single file mode notice |
| --- | --- |
| ![Classic page with tests shown](docs/classic-shown.png) | ![Single file mode notice](docs/single-file-placeholder.png) |

<img src="https://count.getloli.com/@royantar0311-degauss?theme=3d-num&padding=0&scale=0.1" width="1" height="1" alt="" />
