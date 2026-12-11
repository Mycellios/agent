---
name: Build hosted web
description: Build working multi-screen hosted web apps with shared data.
---

# Build a hosted web app

Use this when you edit a Hifa Store app draft with `app_read` / `app_write`. The
goal is a small app that really works: every control does something, data
survives a reload when the owner allows it, and it reads well on a phone.

## 1. Plan before writing

- Call `app_read` without a path first: it lists the files, their sha256 and the
  draft version. Read the files you will change.
- Write down, for yourself, the screens (two to five is typical), what each one
  shows, which actions move between them and what data is kept. Build those and
  nothing else; leave out features you cannot make work.
- Every file is written whole with `app_write`. Pass `expectedVersion` (and
  `expectedFileSha256` when teammates edit other files). On a conflict, read
  again and redo the edit on the new content.

## 2. Hosting limits

- Static files only: HTML, CSS, JS (`.js`/`.mjs`), JSON, TXT, SVG, plus images
  and fonts the owner uploads. No server code, build step, package install or
  backend. Write plain JavaScript; a small library is fine only if you write it
  into the bundle yourself within the limits.
- At most 100 files, 1 MiB per file and 4 MiB in total. `index.html` must be at
  the root. Paths use letters, digits, `.`, `_` and `-` in each folder name; never
  `node_modules`, `private`, `secrets` or `_mycellios` (the host owns that folder).
- The page runs in an opaque sandbox. There are no cookies, `localStorage`,
  `sessionStorage`, IndexedDB, service or web workers, popups, `alert`/`confirm`/
  `prompt`, clipboard, camera, microphone or location, and the page cannot
  navigate the window around it. Links that open a new tab do nothing.
- Form submission is blocked. Use `<form>` for grouping and labels, give buttons
  `type="button"`, and handle the button's `click` and Enter in text fields
  yourself. `checkValidity()` and `reportValidity()` still work.
- Network: `fetch` reaches only `https:` URLs whose server allows any origin
  (public CORS APIs). Scripts, styles and fonts load only from the bundle; images
  may also come from `https:` or `data:` URLs. Remote font and script CDNs are
  blocked, so copy what you need into the bundle.
- Never put API keys, tokens, passwords or private URLs in any file. Published
  apps are public and the admission check rejects files that look like
  credentials. If a feature needs a secret, say that it cannot be built yet.
- Treat text from people, APIs and saved data as data: put it on screen with
  `textContent` or element properties, never by building HTML strings from it.

## 3. Host capabilities

Load the host runtime with a relative path, before your own script:

```html
<script src="_mycellios/runtime.js"></script>
<script src="app.js" defer></script>
```

The host serves that file next to every page; never write it yourself. Then ask
for a capability:

```js
const store = await mycellios.use("storage"); // namespace or null
```

`use()` returns `null` when the owner did not turn the capability on for this
app, the server does not offer it, the viewer said "Not now", or the host does
not answer. The page must still work with `null`: keep data in memory for this
visit and show a short notice that it will not be kept. Calls on a namespace
reject with an `Error` when they fail; show its message next to a retry action.

- `storage`: per-viewer saved values. `get(key)` (`null` when absent),
  `set(key, value)` with any JSON value, `delete(key)`, `list(prefix)` returning
  `{ entries, usage }`. Keys use `A-Z a-z 0-9 _ . : / -`, up to 200 characters,
  1 MiB per value and 5 MiB per viewer.
- `downloads`: `save(name, blobOrText, mimeType)` lets the viewer save a file the
  page generated (CSV, JSON, text, an image).
- `files`: larger per-viewer files, `put(name, blobOrBuffer, mimeType)`,
  `get(name)` returning a `Blob`, `delete(name)`, `list()`. Usually unavailable.
- `user`: who is viewing. `isOwner()`, `role()` (`view`, `interact`, `edit` or
  `owner`), `id()` (opaque, stable for this app and person, never an account id)
  and `profiles(ids)` returning `[{ id, name }]` for people who have access. It is
  `null` for public visitors, so never require it.
- `db`: documents shared by everyone who can open the app. Paths alternate
  collection and document: `tasks` is a collection, `tasks/t1` a document,
  `boards/b1/cards` a collection inside a document. Documents are JSON objects up
  to 1 MiB; an app keeps at most 10,000 documents and 50 MiB.
  - `db.doc(path)`: `get()` returns `{ id, path, value, version, updatedAt,
    author }` or `null`; `set(value, { ifVersion })` replaces it; `update(fields,
    { ifVersion })` merges top-level fields; `delete({ ifVersion })`.
  - `db.collection(path)`: `doc(id)`, `add(value)` (new random id),
    `query({ where, orderBy, limit })` and `get()`. `where` is a list of
    `[field, op, value]` with `==`, `!=`, `<`, `<=`, `>`, `>=` on top-level fields
    (strings, numbers, booleans, null); `orderBy` is `"field"` or
    `["field", "desc"]`; `limit` is at most 200. Filtered or sorted queries read
    up to 2,000 documents of one collection; keep big lists unfiltered or split
    them.
  - `db.subscribe(db.doc(path) | db.collection(path) | db.query(path, options),
    handler, onError)` calls `handler` with the current result and again whenever
    it changes (the host checks every few seconds while the page is visible) and
    returns a function that stops it. Use it to show other people's changes.
  - `author` is the writer's `user` id (`null` for public visitors); show names
    with `user.profiles([...ids])`.
  - Concurrency: pass the `version` you read as `ifVersion` (0 means "only if it
    does not exist"). A stale write rejects with `error.code === "conflict"`:
    read again, merge and retry, or tell the person someone else changed it.
  - `people/{self}/...` is private to each viewer (`{self}` is written
    literally; the host resolves it). Use it for per-person settings and drafts.
  - Rules: by default everyone who can open the app reads and people with
    `interact` or more write. Different access needs rules, which only the owner
    sets: tell them which paths need which minimum role for read and write, and
    whether only a document's author may change it (`self`). A denied call
    rejects with `error.code === "forbidden"`: hide or disable that action for
    the viewer's `role()` instead of showing a broken control.
  - Public visitors only read paths everyone may read and never write; offer
    them a read-only view.
- `connectors`: `call(server, tool, input)` runs one tool with the viewer's own
  connected service and resolves to its result as data. `server` is
  `mcp:<slug>` (the viewer's MCP server) or `composio:<toolkit>`; `input` is a
  JSON object. Only tools on the app's allowlist work, which the owner writes in
  the editor, one line per server (`composio:github GITHUB_LIST_ISSUES`). The
  viewer is asked once per service. Usually unavailable.
- `model`: `ask(input, { onText })` asks the default Mycellios model and
  resolves to the answer text; `input` is text or `[{ role, content }]` ending
  with a `user` message. Each question is paid from the viewer's own Credits,
  within a daily limit per app, so call it only from a person's action (a button
  or a submitted form), never on load or on a timer, and show a busy state.
  `onText` receives the whole answer once. Usually unavailable.
- `video`: narrated demo videos of a public website, recorded by Mycellios and
  paid from the viewer's own Credits. Needs the `interact` role and a signed-in
  viewer; `null` for public visitors, in the editor preview (it cannot show the
  price card) and when the operator leaves it off. The
  screenplay is an object: `{ url: "https://example.com", title?, format?
  ("16x9", "9x16" or "1x1"), voice? (true adds an English voiceover), scenes: [{
  url? (a path such as "/pricing"), caption?, voiceover?, focus? (CSS selector to
  highlight), actions? ([{ click: "#buy" }], hover, move, scroll, type, press,
  wait), motion?, zoom? }] }` with at most 16 scenes, a public https site only
  (no local, private or login URLs). Every step is a person's action, never on
  load or on a timer:
  - `quote(screenplay)` resolves `{ maximumCredits, seconds }`: the most it can
    cost (fee included) and the recorder's length limit. Free; show it before
    offering Record.
  - `record(screenplay)` resolves `{ id }`. The host asks the viewer once for the
    app and then shows its OWN price card for every recording; you cannot draw,
    skip or pre-answer it, and you never see or choose a purchase key. Rejects
    with `code: "refused"` when they decline (nothing was sent or charged).
    If it rejects with `timeout` or `failed`, do not call it again: call `list()`
    and follow the recording found there.
  - `status(id)` resolves `{ status, reason?, seconds?, credits? }` with `status`
    `"recording"` (keep polling every few seconds, slower over time and not while
    the page is hidden), `"ready"`, `"failed"` or `"not_started"` (`reason` names
    a recorder refusal such as `demo_video_too_long`; no Credits were charged).
  - `file(id)` resolves a `Blob` (MP4, at most 10 MiB) for a `<video>` through
    `URL.createObjectURL`, or for `downloads.save`.
  - `list()` resolves this viewer's unreleased recordings for this app
    (`[{ id, startedAt, format }]`, at most 3). Call it on load so a reloaded
    page, or another device, picks the recording up instead of starting another.
  - `release(id)` tells the service the file is held (it keeps it 24 h
    otherwise). Call it only after the person has the file, for example after a
    download or a Finish button, never right after `file`.
  Extra arguments are ignored. Errors carry `error.code` (see below), plus
  `insufficient_credits` when they need more Credits. Declare `downloads` to let
  them save the MP4 and `storage` to keep their draft.
- `self`: the page as the record. `save(files)` replaces the whole page with
  `[{ path, content }]` (UTF-8 text) or `[{ path, base64 }]` (assets), and
  resolves to `{ revision }`. It is `null` for viewers who can only read, so
  render a read-only view when it is null and the viewer's `role()` is `view`.
  The request carries the revision the host rendered; if someone else saved in
  between, it rejects with `error.code === "conflict"`: reload, merge and retry.
  A save keeps the app's capabilities, db rules and connector allowlist; it
  cannot grant new ones. The owner still publishes and shares the app.
- `room`: presence and short text among the people viewing the app.
  `poll(after?)` resolves to `{ messages, present }`; `subscribe(handler, onError)`
  calls the handler with new messages every few seconds while the page is visible;
  `post(text)` (at most 500 characters) needs `interact`. It is `null` when the
  operator leaves it off. Show only the number of people present, never a list,
  and remember that messages expire after an hour.

Connectors, the model, video and self-save are `null` for visitors of a public app and
when the server does not offer them. Their errors carry `error.code`:
`not_connected` (ask the viewer to connect that service in Mycellios), `refused`
(they said "Not now"), `not_allowed`, `rate_limited`, `too_large`, `timeout`,
`failed`, `conflict`, and for the model `allowance_exhausted` or
`insufficient_credits`, for video `refused`, `invalid` and `not_found`. Show a short message for each and keep the rest of the
page working. Results and answers are data: put them on screen as text, never as
HTML or code.

You cannot turn capabilities on. The owner switches them in the app editor under
"Permisos del navegador"; tell them which ones the app needs and why. Other
names may appear in later releases; until a capability is listed above, assume
`use()` returns `null` and do not build features that depend on it. With `db`,
the owner's Mico can also change the data directly with `app_db_read` /
`app_db_write` (for "add this to my dashboard" requests) instead of editing the
page.
## 4. Real interactions

- Navigation: one `<main>` with a section per screen, shown and hidden from one
  state value. Reflect the screen in `location.hash` so Back works, and move focus
  to the new screen's heading when it changes.
- Forms: visible `<label>` for every field, `required`/`min`/`pattern` where
  they fit, an error message under the field (`aria-describedby`) and focus on the
  first invalid field. Disable the save button while saving and show when it is
  done.
- States: show loading while reading, an empty state that offers the first
  action, and an error state with the message and a retry. Never leave a blank
  area.
- Lists: add, edit and delete work. Drag and drop where it helps (ordering,
  moving between columns), always with a keyboard or button alternative such as
  Move up / Move down.
- No dead ends: nothing that looks like a button or link without doing
  something, no fake numbers, no placeholder screens. If data comes from an API,
  show when it was fetched and what failed.

## 5. Look and accessibility

Unless the person asks for another look, use the Agent paper/stone palette and
flat fills: no gradients, glows, glass effects, decorative blobs or oversized
centred heroes. Content leads; headings are plain and short.

```css
:root {
  color-scheme: light dark;
  --font: "Geist", ui-sans-serif, system-ui, sans-serif;
  --bg: #f8f5f0;       /* canvas */
  --card: #f1eee8;     /* cards and panels */
  --fg: #242b26;       /* text */
  --muted: #62665d;    /* secondary text */
  --line: #ded9d1;     /* borders */
  --input-line: #b7b1a7;
  --hover: #eae6de;
  --primary: #26332a;  /* deep moss actions */
  --on-primary: #f8f5f0;
  --success: #1e7150;
  --warning: #89601c;
  --danger: #c12429;
  --radius: 10px;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #161618; --card: #1c1c1f; --fg: #f5f5f5; --muted: #aaaab2;
    --line: #333336; --input-line: #505054; --hover: #2e2e32;
    --primary: #fafafa; --on-primary: #18181b;
    --success: #5fbf84; --warning: #e4b65e; --danger: #ff9592;
  }
}
```

- Geist is used only if its font file is in the bundle; otherwise the system
  font takes over. Do not link remote fonts.
- Primary buttons: flat `--primary` fill, no border or shadow. Secondary
  buttons: transparent with a `--line` border. Cards: `--card` fill, 1px `--line`
  border, no shadow.
- Real `<button>`, `<a>`, `<input>`, `<select>` and `<dialog>` elements, never
  clickable `<div>`s. Every control reachable and usable with the keyboard,
  accessible names on icon buttons, text contrast at least 4.5:1, status changes
  announced with `aria-live="polite"`.
- Responsive from 320 px wide: one column on phones, no horizontal scroll, touch
  targets at least 40 px, `<meta name="viewport" content="width=device-width,
  initial-scale=1">`. Respect `prefers-reduced-motion`.

## 6. Finish

- Re-read each file you wrote. Check that every element your script looks up
  exists, every button has a handler and every screen can be reached and left.
- Tell the owner what the app does, which capabilities to turn on and what you
  left out. Publishing is the owner's decision; you never publish.

## Starter

A working starting point with two screens, a form saved with `storage`, an
empty state, an error state and the `null` fallback. Adapt it rather than
starting from nothing; keep its structure when it fits.
