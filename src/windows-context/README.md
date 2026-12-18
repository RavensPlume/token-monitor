# Codex window locator

On Windows, run `node scripts/build-windows-context.js` from the repository root.
The resulting `build/windows-context/TokenMonitor.Context.exe` accepts
`--once`, `--watch` (default) or the opt-in `--follow-window`. Both persistent modes need an open stdin pipe.
Close it to stop the helper. Stdout is one JSON object per line, on changes
and approximately once per second. Treat silence or process exit as hidden.

By default an unrelated foreground reports only `{"visible":false}`.
Follow mode can retain the last verified foreground Codex window. Hidden,
cloaked, minimized or lost targets produce no visible frame. On reactivation
the helper requires a new UIA sample. A visible frame contains these fields.

| Field | Meaning |
| --- | --- |
| visible | true |
| windowId | Process and native window identity for main-process validation only. |
| background | True only when following a previously observed window behind another application. |
| dpi | Window DPI. 96 is 100% scaling. |
| rect | Physical desktop pixels as {x, y, width, height}. Negative origins are valid. |
| anchor | Same units as rect. An inset gap left of the native indicator or a verified legacy model selector. Null when placement is uncertain. Keep the entire bar inside it. |
| binding | A selected sidebar thread supplies titleHash and projectHash, optionally pageVerified. A verified collapsed header supplies titleHash and headerVerified. Null when selection is uncertain. |

Each digest uses NFC, trimmed ends, runs of whitespace collapsed to one
ASCII space, case preserved, UTF-8, SHA-256, lowercase hex. With a sidebar,
first match the local thread title and project folder name. A thread moved
to another project may retain its original working directory. If the
selected row and its containing document independently confirm a stable
title, the helper sends `pageVerified: true`. A folder mismatch then requires
exactly one matching ID across all local indexes, verified against its
rollout metadata. With a different folder, the worker also checks the same
Codex home's `.codex-global-state.sqlite` read-only. Only the global project
assignments, local projects and projectless membership participate. A moved
local project, including a real project named `临时会话`, requires a verified
page, matching project ID and unique display name. Conflicting assignments
and unsupported project kinds leave the chat unbound. Paths in desktop
settings are never opened. A virtual `临时会话` entry needs membership in
`projectless-thread-ids`. The legacy JSON file supplies that list only when
the SQLite file is absent. Without a
sidebar, require a stable match between the document title and the leading
button of a single visible conversation toolbar. The title must be unique
across all configured local indexes. A missing project digest without the
explicit header signal is invalid. Both paths require a verified local
record header and reject subagents. Accept only one
matching session. Never substitute the most recent session. Treat hashes
as local matching data and avoid logging them.

For paginated conversations, follow one complete chain within the same
local source. For a fork, `forked_from_id` identifies the parent session and
`history_base.thread_id` identifies the page where the fork was made. They
can differ. Trace the referenced page back to the parent root, verifying
the owner, directory, source, ordinals and record boundaries. Replay those
prefixes in order, then the fork's own records. Ignore later parent pages
and retain the fork's own identity. Conflicting or incomplete evidence leaves
the automatic selection unbound.

Background samples cannot nominate a new automatic session. Keep the
foreground selection proof and verify its native ID before analyzing a
background transcript. Keep explicit manual pins separate. The main process
checks the PID, cloaking, bounds, stacking and occlusion. Only the bar and
its detail window may be repositioned. Do not promote a background bar to
global always-on-top. If the native layer library cannot load, the foreground
can still use the original display mode and the background stays hidden.

The locator recognizes Store Codex windows and relies on the installed
app's public accessibility structure. An unavailable header, a missing thread
row, a renamed project, a changed composer or a slow provider can prevent
automatic binding or placement. Each missing field is independent. Use
explicit manual choices for unavailable data. A window ID alone identifies
no particular chat.

Embedded documents are excluded from both sidebar and composer discovery.
Some side panels remain in the accessibility tree after switching chats and
can appear flush with the left edge. A tall left-hand sidebar candidate must
reach the existing composer toolbar baseline before its children are scanned.
The locator skips scrollable conversation groups extending well beyond
the window and checks for a unique composer gap before walking sidebar
rows. Both steps share one traversal budget. An incomplete layout scan
cannot establish a safe gap. An incomplete sidebar scan leaves automatic
selection unbound, so the foreground strip can keep its verified position
without showing a previous chat's metrics. Background following still
requires a verified selection. When an automatic gap exists, the selection
or collapsed header must share its document.

With a visible sidebar, the locator first asks Windows for elements marked
as the current page. Older layouts mark a group and its own button.
Newer layouts mark just the thread button and wrap the project header
and list together. Both require a unique selection and the expected
project and thread hierarchy within the same sidebar. A button alone
also requires two matching reads of its labels and the visible page title.

If the project heading scrolls out of view,
the thread can remain bound even when its title scrolls away too. The
current row and its button must still be available in the accessibility
tree. Two reads must confirm stable labels and a matching title in the
visible document. Missing rows, ambiguous selections or duplicate local
titles leave automatic selection unbound. A hidden thread title under a
visible project heading is still rejected.

If a candidate cannot be confirmed, the locator discards it and checks
the sidebar independently. After a late rejection it filters each level
to the supported containers and candidate buttons. A provider without query support can
use the ordinary raw tree walk. If a combined scan runs out of budget,
the next poll can use the ordinary walk alone. A dense sidebar can
therefore briefly appear unbound. No previous session identity is reused.

When an older conversation has no native indicator, the fallback accepts
only an unobstructed editor above a single row of five visible buttons.
Two buttons form the left group. A wide model selector and two icons form
the right group. Reserve the same 8 DIP padding on each side of the gap
and require at least 80 DIP of usable width.

The composer may place thumbnail buttons before the editor. The locator
accepts only visible buttons contained above that editor and still requires
the original action row, native indicator and padded gap. It never reads
editor values or attachment names. A question panel above an intact
composer does not disqualify it. If a reply field replaces the toolbar,
automatic placement hides the strip until a safe gap returns.

`node --test tests/windows-context/locator.test.js` runs native checks
with a simulated non-target foreground, without inspecting the live desktop.
