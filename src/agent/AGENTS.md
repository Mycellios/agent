- Desktop Pi backups can use the server's scoped desktopTransport without a
  local key. Keep the provider and model checks. Only the exact managed
  insufficient-Credits refusal can stand in for a missing HTTP 402 here.
  Keep webhook recovery bounded to safe server turns before any output or
  action. Never replay Desktop receipts or uncertain payments. Check
  pi-runtime-fallback, server-failover and executor-routine-failure tests.
  After a provider refusal on Desktop before any output or action,
  server failover preserves the first receipt and uses the existing
  nativeSignInBackup segment once. Keep this decision across approval and
  lease changes. In Automatic mode only, confirmed subscription and PC quota
  refusals before output, work or uncertain cost may use one final authorized
  route on a Desktop advertising desktopQuotaContinuation. Preserve all earlier
  receipts. A temporary route hold must not discard an existing checkpoint.
  Before dispatch, preserve that final route and its saved tool results across
  repeated PC outages. Recheck eligibility on reconnect and respect cancellation.
  Only a saved quota probe can follow a restart on the same authorized PC,
  session and project. Keep the relay segment receipts across that change.
  Check executor-turn-checkpoint and desktop-agent-engine across restarts.
  Allow only the exact Pi retry notice and zero-cost rejections.
  Empty, unpriced Pi usage on limits or outages requires pending-charge safeguards for this
  switch. The one exception is a single unpriced call that ends in the managed gateway's exact
  "No request was submitted" refusal (isUnsentManagedRefusal). Check executor-turn-checkpoint, pi-usage and desktop-agent-runtime.

- Codex OAuth uses the earlier of the saved and access-token expiry. On an explicit
  expiry before output, renew under the connection lock and retry the same call
  once, respecting private turns. Keep Desktop renewal on the cloud side of
  desktopModelAccess and never retry private or local-tool calls. Check pi-oauth,
  pi-runtime-fallback, desktop-model-access and desktop-agent-runtime tests.

- Session reads and renewals share Better Auth's IP and budget. Keep the rolling
  `/get-session` window atomic across API replicas and compatible with the previous
  counter during handoff. Credential routes retain their own rules. Check
  `session-read-limit.postgres.test.ts` on isolated PostgreSQL with `VERIFY_DATABASE=1`.

- Release QA sign-in (`packages/auth/src/qa-sign-in.ts`) admits exactly one dedicated
  account: `MYCELLIOS_QA_ACCOUNT_EMAIL` with a password checked against the scrypt
  `MYCELLIOS_QA_ACCOUNT_PASSWORD_HASH` (never the password). Missing or malformed values keep
  `/api/auth/sign-in/qa-password` at 404. The first valid sign-in creates a verified account with
  no password, SSO link or passkey and an ordinary Space; an existing account with any login method
  is never adopted. Keep the per-address limit, the global failure lockout, the audit of failures
  and every other account on its normal sign-in. Provision or rotate with
  `scripts/provision-release-qa-account.mjs`, which writes Infisical and the API value files
  without printing secrets. Verify qa-sign-in and QaSignIn tests.

- Gmail support inbox reviews use the connected account and show proposed replies
  and cases needing attention in chat. Gmail send, reply and forward tools use a
  one-time approval for the exact request, including in Never ask mode. Reject
  sending saved drafts by ID and requests the approval card cannot show in full.
  Verify with the executor-readonly-approval tests.

- For authorized recurring connector updates, Micos use the exposed connector
  to verify a first update and use a native routine when it can access that
  connector. Keep resource IDs, duplicate prevention and verification in the
  routine instructions. Reference approved credentials by name and preserve
  connector write approvals. Verify the update and the routine separately.
  When a connector action is unavailable or fails, inspect the resource before
  using the authorized browser or desktop, and reconcile uncertain writes first.
  Background routines use their own available tools, never the interactive
  desktop or the user's Chrome session.

- Model lists follow upstream releases at run time, as the reference app's auto-updated engines
  do (behavior reference only; its code is PolyForm Noncommercial and not copied).
  `models-dev.ts` reads the public models.dev catalog as data only (bounded, cached,
  last-good copy, off with RAKAZO_LIVE_MODEL_CATALOG=off) and adds agent-ready models
  of connected providers that bundled Pi lacks, on that provider's own protocol and
  host. ChatGPT sign-in keeps its account catalog, whose Codex client_version comes
  from npm with a pinned floor; the managed provider and compatible endpoints are
  unchanged. Claude sign-in (OAuth) requests likewise send the Claude Code version
  from npm with a pinned floor (`pi-claude-code-version.ts`) instead of Pi's bundled
  one, which Anthropic rejects for newer models; verify its test with pi-runtime. `model-listing.ts` sets New/Older from release dates; saved choices stay
  in the main list and search shows everything. Verify models-dev, model-listing,
  models-dev-runtime, pi-codex-catalog and chat-model-picker tests.

- The chat model picker warns "Small context" beside a model whose catalog
  `contextWindow` is below `MICO_MIN_CONTEXT_TOKENS` (32,000: a Mico's own prompt of
  instructions plus about 70 tools measured ~27,700 tokens). The window is optional
  and reported only by the source that knows it (Pi registry for hosted providers,
  models.dev for the provider's own entry, the account's Codex catalog, the
  coordinator's `context_length`); never guess one, and an unknown window shows no
  warning. It only informs: do not block, hide, reorder or change saved models for it.
  Verify chat-model-picker, mico-context, model-providers and mycellios-model-catalog tests.
  Refresh a stale Mycellios catalog when the picker opens. An open picker checks
  for returning network models even while its external catalog still has entries.
  Keep discovery on the authenticated, shared account catalog.
  Group connections and native programs of the same brand in the inline picker.
  Keep their model lists distinct, show the native host reported for the Mico,
  and put the explanation of the two routes behind the information button.

- The web app shows only the default (personal) Space. It never lists, creates, opens
  or configures another Space; a saved selection or link to one falls back to the
  personal Space. Verify `shell-navigate`, `rpc`, `shell-overlay` and `e2e/spaces.spec.ts`.
  Keep Space IDs as storage and authorization boundaries. Development projects
  appear as chat folders. Removing a chat folder archives its owner-scoped metadata. Existing conversations
  and their native workspaces remain addressable. Older APIs omit
  `ProjectSummary.canRemove` and do not offer the action.

- Cadencia is a trusted first-party Hifa Store app, not a published HTML bundle.
  Keep imported media, DSP workers, auditioning and codecs browser-local. Limit
  clips to five minutes/250 MiB; preserve source audio rate and one compacted
  audio/video timeline. Sustained-vowel proposals are acoustic candidates requiring
  individual opt-in, never word alignment or a linguistic diagnosis. Keep original
  files unchanged, review/export invalidation, cancellation, URL/codec cleanup and
  account/Space-scoped memory-cache/reload guards. Verify Cadencia signal, timeline,
  close/cache/UI tests and actual browser export/re-import; retain the pinned media
  dependency/license and synthetic demo provenance. No remote media fallback.
  The loaded editor groups preview and closed waveform/detection disclosures
  beside a compact editing panel with time saved, Create/Download and visible
  cut review. Stack the panels by available container width. Keep per-cut
  audition and precise bounds revealed only on selection. Display bounds
  in seconds with 0.001-second precision; retain explicit vowel opt-in and stop
  audition when its review panel closes.

- The distributable Android host lives in apps/android and packages apps/web unchanged.
  Use WebAuthn in app mode only on supported WebViews. Keep email access available.
  The coordinator binds the official Android signing certificate to the Mycellios
  domains through Digital Asset Links. Verify sign-in with a release-signed APK.
  Native push uses data-only Firebase HTTP v1 messages, the fixed first-party session
  registration endpoint and encrypted session-bound FCM device records. Keep Expo
  tokens separate. Build with the four MYCELLIOS_FIREBASE_* public client values;
  ANDROID_FCM_SERVICE_ACCOUNT_JSON belongs only to API/worker secrets. Initialize
  Firebase in Application for background process starts. Never return tokens or
  cookies over the WebView bridge. Preserve account/epoch checks, deduplication
  and validated internal notification destinations. Keep recent foreground pushes
  in a bounded in-memory buffer and flush unseen entries on backgrounding.
  Confirmed reads carry the actor, Space, chat and message sequence to the
  Android host. They clear only covered reply notices, while an answered
  request uses its separate close signal. Group notifications per Space and Mico
  or group conversation, preserving each child's chat target.
  Android and browser notifications use local 96px BotAvatar snapshots keyed by
  account, Space, Mico and appearance version. Keep image bytes out of push
  payloads. Use the brand icon for missing snapshots, hidden previews and
  groups. Retain the monochrome Android small icon and browser badge. Keep the
  128-snapshot limit equal in the web app and Android.
  Keep com.mycellios.android separate from the legacy Expo preview and use a durable
  release signing key, never the preview/debug certificate. Native capabilities use
  WebViewCompat messages with exact HTTPS origin, main-frame and packaged chat-route
  checks; external pages receive no microphone bridge. Preserve shared reviewed voice
  and Send nonces, foreground-only capture, permission denial and Recents replay guards.
  Live WebView calls need MODIFY_AUDIO_SETTINGS for Android communication routing.
  A microphone prompt may pause the Activity. Complete it only after a grant and an
  unlocked foreground return to a trusted chat. Cancel on navigation, stop or denial.
  Check MicrophonePromptTest and NavigationPolicyTest alongside a first-use call.
  Android app lock is device-local opt-in. Use Android authentication to change it and unlock.
  Cold starts and background returns keep the WebView covered and hide it from accessibility.
  Defer notifications, Quick Tap, share and picker results until unlock. Hide new notification
  previews while enabled. Verify AppLockGateTest and AndroidAppLockSettings tests.
  Do not register a service worker or use web reload updates over packaged assets.
  Build with scripts/build-android-release.sh and verify scoped web/Java tests, APK
  signature, source seal, manual update continuity and physical Quick Tap separately.

- The main, development and floating Desktop preloads publish the same scoped
  API under both bridge names during migration. Renderers prefer the Mycellios
  bridge. Preserve the floating window's narrower methods and keep both names
  out of unprivileged previews. Check preload, desktop, RPC and PWA tests.

- Expo mobile registers both app-link schemes and routes notifications from either.
  Native Android Expo notifications and Maestro flows use Mycellios links and
  the current Expo app ID. Keep old callback URLs
  working while deployed servers and supported builds still use them.

- Native Expo sign-in may share the configured HTTPS OIDC issuer origin with Agent.
  Its authorization proxy accepts only the configured issuer authorize path, client,
  callback, S256 challenge and live server-issued state/nonce. Preserve the upstream
  external-provider flow. The auth allowlist accepts the Mycellios sign-in and
  account callback authorities alongside the installed app scheme. Keep the
  Expo client on the previous URLs until compatible servers are live. Verify
  packages/auth/src/oidc.test.ts and apps/api/src/auth-origins.test.ts.

# AGENTS.md

- The web imports the `@mycellios/core` and `@mycellios/contracts` barrels. A server module reachable from
  either (node builtins, pg, Prisma, the db or adapters packages) becomes a Vite browser stub that throws at
  load or fails the production build; put server-only helpers under core `src/node/` with a `./node/*` export.
  `packages/core/src/browser-barrel.test.ts` walks both barrels and fails on one; check the web build too.

- Manual context compaction is for idle, owned Pi chats and side conversations.
  The background job checks the message sequence, summary cursor, generation and
  queue before summarizing and again before replacing the local summary. Keep
  recent messages verbatim, preserve the visible transcript and meter a bounded
  model call. Do not export manual summaries to semantic memory. Verify
  history-compaction, NewChatControl and the mobile conversation browser fixture.
- Proactive idle compaction (specs/capacity-and-idle-compaction/spec.md) stays off
  unless MYCELLIOS_PROACTIVE_COMPACTION is set. The runtime image accepts this
  build argument with default `off`; worker environment overrides take precedence.
  It reuses that manual path through
  its own `history.compact.idle:<thread>` key, replaced after every Pi turn, and
  only above the token threshold. Set it to `muse` to schedule only managed
  Muse threads and check the last completed turn again at execution. Muse uses
  65% of the default idle threshold (15,600 estimated history tokens). An explicit
  minimum still wins. The summary uses the existing metered resolver.
  Run dispatch keeps memory admission and per-account
  fairness (MYCELLIOS_RUN_ADMISSION_MIN_FREE_MB, MYCELLIOS_ACCOUNT_RUN_SHARE) outside
  claimMicoRun; never change lanes for them. NativeProcessSlots keeps its order and
  holds a free slot only while memory is low and another turn runs. Verify
  history-compaction-idle, run-fair-share and native-process-slots.

- Hosted web sharing follows specs/hosted-web-platform/spec.md phase 2: visibility
  (private by default, space, people, public) is separate from publication and resolved as
  system on every call (hosted-web-access.ts); only public apps use the public URL, others
  load from the signed /api/web-view viewer address, never with cookies. Only public apps
  carry publishedRevisionId (the previous release serves every app with it); others keep
  their live revision in sharedRevisionId, moved with the visibility. Editors work on the
  owner's rows but never change the slug or capabilities; sharing, withdrawal, history and
  Mico stay owner-only. The user
  capability never reveals account ids and answers null to public-only visitors. Verify
  hosted-web-access, view-token, capabilities and bridge tests and
  scripts/verify-hosted-webs-db.ts.
  The db capability (phase 3) keeps documents in hosted_web_docs (new table only, forced
  RLS, Space-encrypted, bound to the app) under the bundle's dbRules, which only the owner
  changes and app_write keeps. Every call rechecks role and rules; people/{self} stays the
  viewer's; public-only visitors read view paths only, never write. app_db_read/app_db_write
  bind to the conversation's app like app_read/app_write and return data, not instructions.
  Verify hosted-web-db, hosted-web-docs, api db, bridge and runtime tests and
  scripts/verify-hosted-webs-db.ts.
  Phase 6 `connectors`/`model` stay unavailable unless MYCELLIOS_HOSTED_WEB_CONNECTORS_ENABLED /
  MYCELLIOS_HOSTED_WEB_MODEL_ENABLED is true, and never reach public-only visitors or an
  editor's preview. Connector calls need `interact`, the revision's frozen allowlist and the
  viewer's own MCP server or Composio account in their own Space (never the owner's, never
  Composio meta tools); model asks use only the default model, holds in the viewer's own wallet
  within hosted_webs.modelDailyAllowanceMicros per UTC day (`hweb:<site>:<viewer>:` call ids),
  no retries. The host asks before the first ask and each server's first call. Verify
  connectors/model/connector-allowlist, bridge and runtime tests and model-credits.postgres.
  Phase 4 `self` lets a viewer with `interact` or more replace the page's files as a new
  live revision: the bridge supplies the rendered revision, a newer one is a `conflict`,
  and the live revision's capabilities, dbRules and connector allowlist are kept so a page
  never widens its grants. Read-only viewers get `null` and render a read-only page.
  Phase 7 `room` keeps ephemeral presence and short text per app, off unless
  MYCELLIOS_HOSTED_WEB_ROOM_ENABLED=true: an opaque host-chosen session, only
  `interact` posts, public visitors read without posting, presence expires after 15 s
  and messages after an hour. Verify hosted-web-self, hosted-web-room, bridge,
  runtime and contracts tests.
  Hosted web media uses the gated assets RPC and signed viewer route. Keep
  uploads editor-only, reads bound to the current revision, existing object
  storage quotas and deletion tombstones. Qualify via verify-hosted-webs-db.ts.

- Team app builds follow the reference app's bot-crew preview (behavior reference only, no
  copied code) through specs/mico-team-build/spec.md. Presence is transient: the
  worker publishes it on the realtime fanout only after an authorized app_read/
  app_write commits, never content, never from clients or models; webs.presence
  streams it to the app owner with session/ownership rechecks. webs.team counts
  real running/queued runs, not presence. The locator script is preview-only and
  answers only its parent; the host accepts replies only from its own iframe and
  cursors never take pointer events. "Construir con equipo" only drafts an editable
  request. Verify hosted-app-presence, web-presence, preview-locator, TeamPresence
  tests and scripts/verify-hosted-webs-db.ts.

- The personal Dashboard uses the dashboard tool in owner-initiated private chats.
  Keep the chat tool schema compact for 32k contexts. Return examples on the
  help action and validate full writes with DashboardAction before saving.
  Keep panel versions bound to the original run, Mico, conversation, owner and Space.
  Complete dashboards use one Markdown report with a validated board of shared
  datasets and widgets. Filters affect only the viewer. Static shares show the
  saved version without viewer filters, respecting the authored column order and
  row limits. Do not infer sums from identifiers, years, percentages or totals.
  For previous-period comparisons with a groupBy field, aggregate filtered rows
  per period in first-seen order. Without groupBy, compare adjacent rows.
  Use the same signed bar ranges for interactive charts and frozen reports.
  Theme presets are scoped to one board and its expanded charts. Keep values
  numeric for calculations and CSV. Use boardNumberOptions for display, with
  fractional rates for percent and an explicit currency code for money.
  Explain in the share dialog that viewer filters do not restrict a link.
  Check dashboard-board.test.ts and the --board-only mode of scripts/verify-dashboard-ui.mjs
  for comparisons, targets, filtered series, keyboard navigation, CSV and older reports.
  The Dashboard uses the existing private chat, model picker and composer.
  Check the selected Mico's own model and engine before requiring the account
  model. When a model is missing, keep the draft editable, defer uploads and
  conversation creation and wait for an explicit send after setup. Settings freezes the
  covered page, so detect the visit with useCoverCount, never a boolean. Resolve card actions
  against the original Mico and conversation in the current Space. Never redirect
  a missing source to another chat or send a suggested draft automatically.
  Preserve the conversation and board state when folding chat or switching mobile views.
  Follow a new board only for a confirmed send in this same Space, Mico,
  conversation, tab and run. A background update must not take over the view.
  Print only the requested board with the current filters and table order, across
  all its pages. Exclude the private chat, feedback drafts and surrounding shell.
  Bind Dashboard chat to the Space resolved by the shell. The personal Space
  does not require an explicit selection. Keep that case in the dashboard fixture.
  Only the owner shares a fixed report version through the artifact controls. Live
  counts for messages, completed runs, model calls and open task chats refresh
  without model calls or shell commands. Keep the dashboard snapshot header
  private when serving a shared report. Preserve family-scoped drafts when a new
  version arrives and keep earlier comments attached to their source version.
  Scope synced layout and drafts to the owner and Space. Import device state
  only into an empty revision. Preserve unsent changes on a revision conflict
  and keep open tabs local. Preserve manual order and sizes in responsive grids.
  Scheduled connector reads require explicit opt-in and a currently authorized,
  free, read-only operation. Keep the last successful result on failure and
  discard results after the source or its permissions change.
  An explicit link authorizes only future timer runs of a private recurring routine
  to update the selected report family. Recheck ownership, Space, Mico, routine
  provenance and the current link at write time. Linking or unlinking must never
  run, resume or reschedule a routine, or move the public version of a report.
  Keep the welcome scene and chart dot fields bounded, pause them offscreen
  and honor reduced motion. The scene (DashboardSpores.ts) also stops on request
  and after a rest without input, draws fewer spores on weak graphics and keeps a
  still drawing without WebGL2. Empty-panel suggestions preview on hover or keyboard
  focus and only prefill a draft on activation. Keep sample data in QA.
  Keep the selected interval when expanding charts. Compute the change, mean
  and maximum from non-null observations in the inclusive range of the primary
  series. Expanded multi-series board charts compute that same interval for
  each series. Show no statistics for fewer than two values.
  Check both dashboard.test.ts suites, dashboard-layout.test.ts,
  dashboard-interval.test.ts, artifact-shares
  and node scripts/verify-dashboard-ui.mjs. Run npx tsx scripts/verify-dashboard-db.ts
  for the isolated PostgreSQL migration, protected shares and scheduled reads.

- Artifact share links follow specs/artifact-share-links/spec.md. Only the owner
  creates, moves or revokes a link from the Library (`artifacts.share/unshare`);
  Micos have no share or publish tool. One unguessable token per artifact family,
  pinned to the version shared; revocation and artifact deletion end it. The
  public `/api/shared/<token>` route is sessionless, mounted before CORS/auth,
  reads in system context and keeps artifact content under `SHARED_ARTIFACT_CSP`
  (opaque origin, no network, no forms, noindex). Only the password prompt may
  submit a same-origin form. Keep protected tokens out of the public share table
  so older readers cannot serve them after rollback. Verify the password on
  each access and never include report metadata in the prompt.
  After rollback an owner can explicitly publish a separate public link from
  the older app. While both links coexist their tokens must differ. Protecting
  a public link when no protected link exists keeps the address and requires
  the password on every subsequent access. On upgrade, show any public link,
  retire it when reapplying protection or moving the protected pin without a
  password, and revoke both links together.
  Keep the legacy public table writable and the protected-table guard active.
  scripts/verify-dashboard-db.ts exercises the previous public write queries
  and the shared public reader on migrated PostgreSQL without starting the old binary.
  Render inline only the listed
  safe types; everything else downloads. Verify artifact-shares and
  ArtifactShareButton tests plus scripts/verify-artifact-shares-db.ts.

- Chats accept arbitrary files within the existing upload size and count limits.
  Keep known media types for previews, including when a picker reports
  application/octet-stream, and use opaque downloads for other types. Excel
  (.xlsx) keeps its MIME type and suffix without a workbook preview; the server
  never parses workbooks. Stored types stay ATTACHMENT_STORED_MIME_TYPES (known
  list plus the opaque type), also in workflow files. Opaque copies on a Mico's
  computer keep only a short alphanumeric suffix from the name. Verify attachment
  core, thread-artifacts, API, workflow-transfer, mobile picker and Private Mico IPC tests.

- Word (.docx) attachments preview in the chat file card, review workspace and
  Library, as the reference app's file preview does (behavior reference only; no
  copied code). `lib/docx-preview.ts` bounds the file (20 MiB, declared ZIP
  expansion), converts it with the pinned mammoth in a terminable module worker,
  keeps only embedded raster images and sanitizes the HTML with a private DOMPurify
  allowlist before DocxViewer renders it with app tokens. Never fetch linked
  resources or run document content; failures show the existing error with the
  download kept. Shared links keep downloading .docx. Verify docx-preview,
  DocxViewer and the media-preview E2E.

- PC app control (`pc_windows`, `pc_snapshot`, `pc_act`) follows
  specs/desktop-accessibility-control/spec.md. Desktop runs the pinned agent-desktop
  CLI (`app-control-runner.ts`, SHA-256 verified before every call, Windows x64 only)
  from resources/app-control with a minimal environment and a private state folder
  that the CLI itself creates. It is offered only while the owner's separate native
  opt-in is on (bound to host consent, cleared on revocation) and never to routines,
  webhooks, takeovers or project sessions. Text goes on stdin; never pass --headed.
  pc_act always asks for approval; only refs from the host's own snapshots are
  accepted and Mycellios, password managers and security prompts are refused.
  Report an action as done only when the result is confirmed. Verify app-control,
  host-app-control, executor-readonly-approval and windows-installer tests; unit
  fixtures do not qualify a real installed Desktop session.

- Cloud chat PC control uses the separate, negotiated Desktop account channel in
  `packages/adapters/src/cloud-app-session.ts`. Keep the pinned Engine inputs
  untouched. One owner-authored main-chat Pi turn on one explicitly selected
  Windows x64 PC, with one native consent per session, a visible indicator with
  Stop and a 30-minute limit. `pc_act` follows the owner's approval settings and
  the API dispatches only the recorded action, once. Never bind a Mico, route
  through its general sandbox, grant access to routines or run text from the
  model. Keep forbidden apps and password values out. `cloud-app-policy.ts` also
  excludes terminals and browser windows showing Mycellios or a password vault,
  and the live window is checked again before each action. The durable receipt
  restores text only. Exercise this path with
  `node --import tsx scripts/verify-simulated-pc.ts --cloud-apps` and the existing
  relay and host suites. See `docs/cloud-chat-pc-control.md` for installed QA.

- The offline cloud-chat exercise uses only `FakeSandboxProvider.simulatedPc`.
  Keep the three application tools scoped to the owner's private interactive
  text turn and the fixture document. Device consent and one-time chat approval
  are separate. Invalidate references on Stop, revocation, expiry or disconnect.
  Never substitute a sandbox, native relay, real file or command for the fixture.
  Run `node --import tsx scripts/verify-simulated-pc.ts` from `src/agent`.
  Add `--web` for the native chat exercise or `--verify-web` for Chromium.
  Keep both on loopback with a disposable account, outside the shipped app.
  Recovery must refill only the draft, never restore access or resend it.

- Native PC screen sharing (`specs/native-pc-screen/spec.md`) is a human-only
  route for an owned Mico. Negotiate it on the existing account Desktop relay.
  Keep separate native approvals, a single expiring viewer on the PC, an
  emergency stop and bounded input. Do not expose it as an agent tool or
  attach PC frames to a conversation. Check the native screen session, relay
  and computer overlay tests and qualify the installed Windows route.

- read_video follows the reference app's video reading (behavior reference only; its code is
  PolyForm Noncommercial and not copied). `packages/adapters/src/video-reader.ts` runs
  in the worker: a pinned yt-dlp verified by SHA-256 before use, site extractors only
  (`default,-generic`), a public-address check before any command, 500 MB/720p and
  15-minute bounds, a private temporary folder removed afterwards, and ffmpeg for
  frames and audio (the compose image installs it; without it the tool returns text
  only). Captions come first; speech uses only the owner's Voice connection
  (`video-transcriber.ts`), never another payer. It shares web_fetch's per-site
  approval through `SITE_FETCH_TOOL_NAMES`. Page text is untrusted data. Verify
  video-reader, approval-ask, action-approval and executor tests; fixtures do not
  qualify a real download.

- Silent delivery does not disable continuation of durable authorized work in Pi
  or native runtimes. Keep scripts, ephemeral setup/retrieval/compaction and
  one-shot internal generations outside that loop. Retain persisted continuation
  counts, Stop, approvals and ordinary Credit admission on every model call.
  The owner's autoContinue default is on and each Mico may override it.
  Store User.autoContinue and nullable Bot.autoContinue in their own columns.
  Older servers require the existing preferences JSON to remain unchanged.
  Turning it off disables extra completion turns and reviews, preserving command receipts,
  checkpoint recovery, the plan and repeated-call guards. Private task threads
  can check a text-only acknowledgement. A direct request from a teammate
  may reconsider one bare acknowledgement before any tool use. Require
  onlyAcknowledgesRequest and a concrete gap. Exclude FYIs and status replies.
  A plain question during work or an ordinary ask_user card gets at most one
  reconsideration within the same review budget. Skip extra calls for ordinary
  text-only chat with no pending work. A bare invitation to continue keeps
  the plan open even when a reviewer fails. An explicit hold still wins.
  Require a concrete independent step and canProceedWithoutUser, never invent
  an answer. Keep approval, credential, takeover, location, app and plan cards
  outside this check. Check work-continuation, finish-check, pi-runtime-fallback,
  native-agent-runtime, executor-agent-tasks and verify-mico-settings-db.ts.
  Pi shares the task tool budget across the parent and subagents. Plan updates
  and internal tool discovery use a separate cap of max(8, configured limit).
  Give the model the remaining task budget so it can prioritize verification and
  close its plan. A committed `ask_user` answer starts a fresh budget once for
  that checkpoint and retains the plan and prior tool results. Automatic plan
  starts, approval replays and retries keep their existing budget. Verify with
  the Pi checkpoint, catalog and tool-dispatch tests.
- `await_event` parks a private Mico request as a `waiting_event` child of the
  existing Task tree. It waits for an owned run, the next owned routine result,
  or a bounded future time; external events use the existing routine ingress.
  Reconcile under the same scoped work lock, fence the source run, and return
  failures/expiry without claiming success. Pause/cancel prevent wakeups; no new
  scheduler, credentials or model polling is involved. A return that settles in
  the same sweep as another child uses the persisted delegation revision for
  the next return nonce. Replace the previous return prompt block on each arrival
  and use work_status to inspect earlier results from the task tree. Apply the additive
  `20261116150000_event_wait_delegation_state` migration before enabling waits;
  it extends the existing delegation-state CHECK without changing older states.
  A wait wakes its request once, in its conversation (reopened if archived), and
  that turn gets the original request and the saved note as data. The conversation
  shows one collapsed line after the turn that opened it (`ConversationWaitRow`: who continues
  and when; inside, the note, the request and Cancel the wait), never a card by the composer.
  The line stays as "Wait over" or "Wait cancelled" for two days (`tasks.waits` with
  `includeClosed`), or for the session on servers without it. A resting Mico's roster row says
  what it waits for (`eventWait`), below any other state or unread reply, and the Conversations
  pane marks it. closeEventWait serves the line and close_wait under the same lock: it reuses the tree cancellation, ends a
  parked request with nothing else pending without a turn, and never reports a
  woken wait as cancelled. list_waits/close_wait reach only the Mico's own waits
  (other conversations only where its history reaches) and are idempotent. Archive
  keeps a request parked only on waits; Stop cancels it. Long-job guidance (check
  within ~15 minutes in the turn, otherwise a wait; never sleep loops or provider
  schedulers) goes with await_event. Inspect through
  `work_status`; validate with `scripts/verify-autonomy-waits-db.ts` on its fresh
  disposable loopback cluster, the event-waits/work-continuation, conversation-waits, ConversationWaitRow and
  executor-agent-tasks tests and `node scripts/verify-mico-tasks-ui.mjs`.
- The daily pending review (`specs/proactive-micos/spec.md`, phase 1) is on unless
  `MYCELLIOS_PENDING_REVIEW` is `0`, `false` or `off` (`killSwitchOn` in core `operator-switch.ts`, shared by
  the pending review, proactive looks, Needs you and open loops switches). A person-started `scratchpad_add` adds one ordinary routine,
  "Pending review", with a `pending` watch: a database-only check (no computer, no model) every
  12 hours that starts at most one review per 20 hours and per UTC date and settles when nothing is forgotten.
  The scheduled review note describes old items and checks the same task before reporting
  a current blocker. Strip both review and change notes from owner instructions in
  `routineTaskInstructions`. Check the routine-watch tests.
  The `pendingReview` record in the Mico's preferences, written under a row lock, makes creation
  atomic and a deleted routine final even after the history is cleared; the routine is identified
  by `PENDING_REVIEW_SOURCE` in its provenance, never by name. Never create it from a routine,
  webhook, group or member turn. Its turn gets only `PENDING_REVIEW_TOOL_NAMES`, enforced on the
  final tool list, connector discovery and dispatch. Test runs also need the switch. On every attempt of a run of the review
  routine (scheduled or Run now) the executor ends it quiet, before any PC wait, computer, Credit reservation or model call, when
  the switch is off; and, while the run has no prior work of its own (`reviewRunHasPriorWork`: no checkpoint or takeover to
  resume, no event of its own turn such as a tool call, effect or `role: "bot"` message. Read message roles through
  the decrypting client in batches because encrypted event JSON cannot be filtered by role in SQL. An owner message queued behind it,
  claimed steering, `run.started` and `routine.fired` never count: first attempt, setup retry, restart that never reached its
  turn), when the forgotten items re-read with `readForgottenReviewItems` are none. A scheduled claim is provisional
  (`pendingReviewClaimState`: `lastReview` is the run's `createdAt`, `previousReview` the review before it); such a quiet run
  without prior work gives exactly that claim back (`releasePendingReviewClaim`, compare-and-set; never a Run now, retry or newer
  review), only after its quiet completion committed: a completion that failed or lost its lease keeps the claim for the
  recovered run. Quiet pending ticks preserve both review timestamps and the day fingerprint, comparing the state before
  writing so a release cannot be undone. Release rechecks once if a tick refreshed the state concurrently.
  Every routine creator (tools, API and the owner's Create, which `insertOwnerRoutineWithinLimit` limits for active
  rows only, fleet, pending review, evening check, its claim and Run now) takes `lockRoutineWriters` (schedule-tools): the chat the new row
  points at FOR KEY SHARE, then the Mico row FOR UPDATE, then routine rows, the order finalizeRun uses (thread first, bot last),
  in a `withTransactionRetry` transaction with wake-ups and events after commit; the limit (`MAX_ACTIVE_ROUTINES_PER_BOT`) and
  name are checked again with every insert (no Needs-you lock). A queued review whose routine was deleted or retriggered stays
  restricted; preferences the server cannot read are never rewritten, and the Mico settings
  update takes the same row lock. Check
  `pending-review`, `routine-watch` and `executor` tests, and `routine-writers.postgres.test.ts` and API
  `routine-owner-limit.postgres.test.ts` (`VERIFY_DATABASE=1`, one file at a time, also as a role without superuser or
  BYPASSRLS) for lock order, the limit, prior work and the claim release.
- Proactive looks (`specs/proactive-micos/spec.md`, phase 2) are available unless `MYCELLIOS_PROACTIVE_LOOKS`
  is `0`, `false` or `off`; each Mico's look stays off until the person turns it on
  (`MYCELLIOS_PROACTIVE_LOOKS_PER_DAY`, default 24). Keep exact-ID operator limits
  (MYCELLIOS_PROACTIVE_LOOKS_PER_DAY_BY_BOT, 1–96) shared by status and scheduled gates.
  One routine per Mico, identified by
  `PROACTIVE_LOOK_SOURCE` in its provenance and run in its main chat, is made, edited, paused and
  removed only by the `proactive.*` procedures (owner only) under the bot row lock, with the
  `proactive` record in `Bot.micoPreferences`; no routine, tool or model creates it or turns it back
  on, and a routine the owner deleted stays deleted until they turn it on again. Preferences the
  server cannot read are never rewritten. The legacy group API uses `onlyIfNew` and must skip
  existing schedules and paused checks. In Connections a single `watch` change requires an assigned
  source. First consent creates an `eventsOnly` look without periodic model turns. Recheck grants
  under the same lock. Preserve pre-existing schedules, limits, pauses and safety stops.
  Its turn is read-only: `PROACTIVE_LOOK_TOOL_NAMES` plus
  connector tools that declare `readOnly: true`, enforced on the final list and at dispatch (also
  after a catalog call is resolved); a look whose routine vanished stays under the review limits.
  `wakeRoutine` checks `evaluateScheduledLook` before any run: switch, setting, the rolling 24 h
  budget (Run now, nonce `routine-test:`, never counts) and 14 days without the owner's own message;
  skipped looks make no model turn and are only logged, and the long absence pauses the routine with the
  reason. A notice with no reply never pauses it (owner decision, 2026-12-31): `unanswered` stays in the
  contract only to read records paused before.
  Optional Gmail, Google Calendar, personal Outlook (Inbox and default calendar), JMail and
  JChat checks share the managed wake-up slot. Advertise supported sources and require separate
  consent per Mico. Match meeting and reply signals only to unambiguous private plans. Never treat
  a matching subject as proof of completion or approval. Recheck each source and the plan before use.
  Use eventAccounts for explicit consent per account and source. Keep legacy eventSources
  separate and require a unique eligible account for those. Discover account metadata only
  in Connections. Outlook still uses only its two fixed list tools. Keep the five-minute
  baseline and burst checks independent of the cron. JMail and JChat require
  explicit per-Mico selection and a single assigned OAuth Jarvis server in the personal Space.
  Pin the grant, check the read-only tool list and revalidate before publication. Use only
  jmail_sender_search_threads, jmail_sender_read_thread and jarvis_chat_incoming for these events.
  Jarvis-only looks skip general connector discovery. Only a verified personal reply may
  trigger an alert through an open item, subject to the regular limits and notification settings.
  Use the same MCP connector for in-process API jobs and their executor as for the worker.
  Keep excess fingerprints pending across bounded reviews. Jarvis catch-up starts after
  activation and reaches back at most 24 hours, including after a delayed wake-up.
  Bind reads to the owner's granted account and recheck changed items before the turn.
  Store only fingerprints, routing and outcome
  metadata in watchState. Never expose the batch tool to a look. Check proactive-event-check,
  proactive-event-scheduling, look-attention and scripts/verify-proactive-notices-ui.mjs.
  At a managed wake-up, check explicitly selected unfiltered calendars at most every two
  hours for meetings within 48 hours. Store private projections in the encrypted per-thread
  review row (generation 2147483647, lastSeq -2). Recheck permissions before display.
  Keep meeting drafts out of delivery and model inputs. Check proactive-meetings.test.ts.
  Managed routines (look, pending review, morning brief and the evening check of open loops) are classified once by provenance for every trigger
  with one helper, `managedRoutineSource` (reserved name AND `createdByTokenId = null`; a credential's routine
  with that name is ordinary everywhere). A webhook wired to one gets the same limits; a vanished routine fails
  closed. Every outside entry (signed routine events, the bot's webhook, GitHub, messaging, Mico scripts and API
  keys) selects routines with `unmanagedRoutineWhere()`, so a managed routine never starts from one even if an older
  row still has the trigger on, and every save of one writes `MANAGED_ROUTINE_NO_OUTSIDE_TRIGGERS`. They are never
  edited or deleted by the model's schedule tools, never auto-retried (no retry job is even queued) or rerun after a
  reconnect, and the generic routine edit never changes their schedule, zone, place or trigger (no webhook, GitHub
  or messaging trigger; the review keeps only its pending watch, the look and the brief no watch and no prompt
  change; the brief changes there only name, notifications and on/off, the last through `updateMorningBrief`).
  `wakeRoutine` pauses a managed routine whose trigger does not match its kind before any watch or check. The person's activity is
  counted from turns they started (`user`, `call_end`, or a follow-up from a user message; never a
  Space member's or an outside chat's), never from stored webhook or messaging messages. Check `proactive-look`, `routine-scheduling`, `executor-readonly-approval` (look turns), API
  `proactive-look` and web `ProactiveLooksSettings` tests.
- The merged "Needs you" list (`specs/proactive-micos/spec.md`, phase 3, first two slices) is on unless
  `MYCELLIOS_CHIEF_OF_STAFF` is `0`, `false` or `off`; while off, `needsYou.list` answers `available: false` without
  reading and the web hides it. The list read is deterministic (no model, no writes): `collectNeedsYou`
  reads the caller's own Micos in the request's Space (owner role only), never a Space member's turn
  (looks included), a member's conversation, an outside chat, a group chat (archived on the group and
  not openable from the list) or anything archived, only in a Mico's main chat or its conversations.
  Every read starts from what needs the person (joined to the caller's own non-archived Micos; names
  read afterwards, never a bounded Mico list) and is bounded only after the query has excluded what
  is not listed and ordered the rest by the list's priority (replaced failures, "Run now" looks,
  answered looks and other Micos' items never take a slot); every waiting answer within its bound is opened and
  classified before any cut (old questions never hide an approval). The ask is sealed (approvals cannot be told
  apart in SQL), so the waiting bound is a mixed window (`waitingWindow`: half the longest waiting, half the newest,
  ranked from both ends in one query, never overlapping): 200+ old questions never hide a recent approval nor 200+
  new ones an old approval; past the bound the ones in between are left out and `truncated` is set; forgotten items are counted per
  Mico and titled by one row per Mico (DISTINCT ON, id tie-break). A read past its bound sets
  `truncated` and the panel says the list is incomplete (never the empty state). One ask per waiting run, from its own
  thread, with a stable tie-break; the Leadflow decision card (`isLeadflowDecisionWait`, the db's
  rule) is a question without text, and so is a sealed message that cannot be opened
  (`isUnreadableMessageError`; read one by one, the rest still listed, a database failure still
  fails). The core's `mergeNeedsYou` ranks it; pages use a sort-position
  cursor, never an index (an item that changes kind between pages can be missed or met again), so
  the web never shows a key twice and rebuilds its visible extent from the first page on every
  refresh and "Show more". Only the newest read changes state or the timer; NOT_FOUND/FORBIDDEN/
  UNAUTHORIZED or `available: false` on any page hide the list and stop it, other failures retry. The default level comes from
  the kind (`NEEDS_YOU_LEVELS`): Now = approval (paid backup cards included), question, takeover,
  failed person work; Today = failed routine run (also when the routine was deleted), unanswered
  raised look, forgotten scratchpad items. An active risk or deadline within four hours recorded
  on an open note can promote a scheduled look to Now. Keep Today quiet and route the look
  link through the authorized final reply in the same chat. `detail` carries only text the person already sees
  elsewhere (an ordinary question, a routine name, a scratchpad title), never approvals, secrets,
  the Leadflow card, errors or model output. Second slice: `needsYou.update` (same switch, owner role, checked
  before anything is read; 30 per minute per person and Space) is the only writer of `needs_you_item_states`
  (one additive migration, tenant RLS, listed in ROW_SECURITY_MODELS, bot FK cascade): one row per person,
  Space, item key and `since`, with kind, Mico, `done|raised`, `useful|not_useful` and times, never content.
  No Mico, routine or model tool reaches it. The key and `since` must name an item of the caller's own
  freshly collected list (Mico comes from that item); the caller also sends the kind and count it was shown,
  and another kind, a larger count, another version of a listed key (forgotten keys end in a 16-hex hash of
  the set's sorted ids, computed in the list query, so {A,B} to {A,C} is another item; another `since`) or an
  item hidden by done is refused as changed (CONFLICT; the web reads the list again and says so only after
  that read succeeds). Repeating what the row already says changes nothing and is no error. A row
  applies only to the item of its own kind (a done on an unreadable approval shown as a question never hides
  the approval); a write takes over the other kind's row of the same key and `since` only if it read it
  unchanged before its list, otherwise it is refused as changed. Writes run in one transaction under a per-person-and-Space advisory lock: delete rows older
  than 60 days, then rows of items gone (only rows this write read, unchanged, before collecting its list and
  not updated after the write's instant: a row another write made meanwhile is kept), then count the cap, then upsert the whole row; done stores the
  exact count now. Rows untouched for 60 days are filtered out of every read before any decision. The 30 per minute limit is per API process (not shared between instances; accepted). `applyNeedsYouStates`
  (core) leaves out a done item while `since` and kind match and its count has not grown (a done that no
  longer holds can be raised anyway again), never hides for feedback,
  and holds back only `raised_look`/`forgotten` (NEEDS_YOU_HOLDABLE_KINDS) of one Mico after 2 Not useful
  in 14 days unless the newest is Useful; held items come apart in `held` (max 50) and `raise_anyway` (only
  on a held item) shows that occurrence again. Each write deletes rows untouched for 60 days and rows of items
  gone from an untruncated list unless their feedback is under 14 days; a person keeps at most 2,000 rows.
  `list` says `actions: true`; older servers omit it and the web stays read-only. Check core, adapters and
  API `needs-you`/`needs-you-state` and web `NeedsYouOverview` tests; `needs-you.postgres.test.ts` and
  `needs-you-state.postgres.test.ts` need `VERIFY_DATABASE=1` on isolated PostgreSQL (run them also as a role
  without superuser or BYPASSRLS, where the second asserts the policy itself).
- The morning brief (`specs/proactive-micos/spec.md`, phase 3, third slice) is off unless
  `MYCELLIOS_MORNING_BRIEF` is `1` or `true` (`optInSwitchOn`) and `MYCELLIOS_CHIEF_OF_STAFF` is on; while off it can only be turned off.
  One managed routine per person and Space, identified by `MORNING_BRIEF_SOURCE` in its provenance with
  `createdByTokenId = null` (never by name; credential names starting with `mycellios:` are refused at issue and
  by the routine API), runs in the main chat of the Mico the person picked; its settings are the `morningBrief`
  record in that Mico's `Bot.micoPreferences` (no schema change), written only by the owner's `morningBrief.update`
  and the brief's own admission and turn. Every change (`updateMorningBrief`, the routine list's edit and delete)
  is one transaction under the person's advisory lock (across Spaces), then the Mico rows in id order (also in the
  bulk preferences update, archiving and deleting a Mico, which re-read its runs under that lock), then routine rows.
  The routine list's edit passes the routine it read (`routineId`, checked in the transaction) with its on/off, name and
  notifications, all or nothing; a move keeps the routine's name and notifications: a move makes the destination's routine with the origin's record
  (day, attempt, delivery) and removes the origin in the same transaction, so a concurrent change waits its turn and
  is never lost (no claims, no "busy"); a refusal rolls everything back. Only Micos on the server's Pi engine send
  it (the only engine that enforces the 4,096-token output ceiling): the screen lists only those and explains a
  pause, the API refuses another engine (`engine`), and admission and the turn end quiet on one. The cron is the
  chosen local hour (6..11, default 8) plus a fixed 1..14 minute per person, weekdays by default, in the person's
  saved `User.timezone`; without one it is neither made nor sent (no UTC guess); a changed zone realigns the routine.
  Saving or clearing the zone (`preferences.update`, `adoptTimezone`) calls `realignMorningBriefTimezone` (person's
  lock, every Space): cleared, each brief routine stays on with no `nextRunAt` and its wake-up cancelled (status
  `no_timezone`, no next time; a wake-up without a zone also clears it, never a run); saved, it follows the zone from now.
  The day is judged only by instants in the zone in force (`lastDate` is display only). Runs carry their provenance
  in `Run.clientNonce` (`mycellios:morning-brief:<userId>:<admission instant, ISO>`, `:manual` appended for Run now, so
  its history says Run now; never a local date, which a zone change could make two days share; runs of earlier
  releases end in a date and stay briefs); a repeat Run now returns the person's manual run of this routine whose
  instant falls on today in the zone in force: a run whose routine was deleted stays a brief (`isMorningBriefRun`),
  never a review. One model turn a day per person across all Spaces and Micos, scheduled or asked for:
  `evaluateMorningBrief` (pure, in `wakeRoutine`) skips without writing; `claimMorningBriefRun` claims the
  occurrence, re-checks and writes the run and the day in one transaction (of two wake-ups only one claims), and Run
  now goes through `queueManualMorningBrief` under the same admission (switches, setting, engine, zone, owner,
  non-empty list, the person's briefs of every Space). The record keeps the day's attempt (`attemptRunId`,
  `attemptFingerprint`) apart from the last delivery (`delivered*`, an attempt whose run completed and was not
  quiet); "unchanged" compares with the delivery only. `prepareMorningBriefTurn` runs before the model on every
  start or resume: switches, the admitted attempt, the routine still managed and on, engine, owner, zone, the
  [hour, hour+3h) window of the run's own local day in the zone in force (Run now: 3 h from its creation), the
  person's first brief run of that day across Spaces (a zone change can admit two; the earlier keeps the day), a
  non-empty list and, for scheduled runs, a list different from the last delivery; otherwise the run ends quiet
  with no model call. Before its PC is asked, the executor ends quiet a brief (by provenance) whose engine is not Pi,
  so it never waits for an away PC. The turn gets only `MORNING_BRIEF_TOOL_NAMES`, no connector tools, enforced on the built-in
  selection, the final list and at dispatch, the output ceiling on the primary and every backup model, and the
  merged list as escaped data (the same `needsYouView` as the API). A brief run never counts as the later run that
  replaces a failure in the list or the sidebar (`COALESCE(clientNonce, '')`, so a run without a nonce still does).
  Check core/adapters `morning-brief`, `routine-scheduling`, `executor-readonly-approval` (brief turns),
  `executor-routine-failure`, API `morning-brief`, `router` (managed edits), `routine-rerun`, `mico-settings-unreadable`
  and `mico-routines-http`, contracts `mico-credential-name` and web `MorningBriefSettings` tests;
  `morning-brief.postgres.test.ts` (real concurrency, dates relative to the database's now()) needs
  `VERIFY_DATABASE=1`, also as a role without superuser or BYPASSRLS. Known gap: deleting the Mico (or Space) that
  sent today's brief deletes its runs and record (cascade), so a brief turned on elsewhere the same day can make a
  second billable turn; closing it needs per-person evidence that survives that deletion, which needs a migration
  (the suite keeps it as an expected failure). Keep `MYCELLIOS_MORNING_BRIEF` unset in production until it is closed.
- Open loops (`specs/proactive-micos/spec.md`, phase 5) are on unless `MYCELLIOS_OPEN_LOOPS` is `0`, `false` or `off`. With it on,
  only turns the owner started themselves (`isOwnerStartedRun`: never a webhook, routine or introduction turn) in
  their own private chats with a Mico (never a group, outside chat, Space member's or shared conversation, an
  archived or deleting one, or a managed routine's turn), and only when the turn's final tool list offers
  `scratchpad_add`, get `openLoopsInstruction`: write an unanswered question or unfinished task with
  `scratchpad_add`, title prefixed by `OPEN_LOOP_MARKER` (`↺`, no schema change; `scratchpad_update` keeps it), and
  mark it done when resolved; with the switch off the instructions are unchanged. Marked items count as forgotten
  after 3 hours (`OPEN_LOOP_STALE_MS`, `ltrim(title) LIKE '↺%'`) in the pending review and the Needs you forgotten
  source, same keys, fingerprints and actions. The evening check is one managed routine per Mico
  (`OPEN_LOOPS_SOURCE`, `createdByTokenId = null`) in its main chat, on by default per Mico: with no saved
  `openLoops` record every reader applies `effectiveOpenLoopsSetting` (on, default hour) and the routine is made by
  `ensureOpenLoopsRoutine` when the owner-private turn first writes a `↺` item (or on Run now), only while there is
  no record and no check routine; a saved record (an explicit off included) always wins and the owner-only
  `openLoops.*` procedures turn it off, back on or change its hour; settings are the strict `openLoops` record in that Mico's `Bot.micoPreferences`
  (hour 16..21, default 19, plus `since`, `lastAt`, `attemptRunId`), written under `lockRoutineWriters` (main chat, Mico row,
  then the routine row; no person lock). Run now first returns an overlapping Run now read without locks (its reply may be
  publishing), then decides again under the locks; both reads use the server time at entry to either API handler, before lazy
  routine and thread creation, and count as overlapping a Run now still
  unfinished or completed/failed at most `OPEN_LOOPS_MANUAL_OVERLAP_MS` (10 s) before it (never a cancelled one), so two presses
  together make one turn. Needs a saved `User.timezone` (no UTC guess; a zone change realigns it with
  `realignOpenLoopsTimezone`, only while the switch and that Mico's setting are on) and the Pi engine with a model the
  server calls (`openLoopsMicoAllowed`: a device model on the Mico's PC is refused as `engine` in status, setup, admission
  and Run now, which the API refuses before making a routine or queueing; the settings screen offers turning it back on only
  where `openLoopsMicoAllowed` holds). Status reports `routine_limit` (no free routine slot) or `name_taken` (another active
  routine outside a group has its name) while the check is on by default but not made yet, from the same check creation uses. The routine
  editor changes only its name and notifications directly; on/off goes through `updateOpenLoops`
  (`updateOpenLoopsRoutine`), which alone computes its schedule from the saved zone. `evaluateOpenLoops` (in `wakeRoutine`, no writes) checks switch,
  setting, engine, zone, the [hour, hour+3h) local window, one scheduled check per local day of this Mico (record and
  this Mico's own scheduled runs), 14 days of inactivity, then the deterministic pre-filter (`openLoopsWork`: no model,
  zero cost): `collectOpenLoopThreads` reads at most 20 of the owner's chats with this Mico active in the last 24 h
  (12 newest messages each of the last 24 h after `contextStartSeq`, both applied in SQL before anything is opened;
  only the person's own and this Mico's non-managed replies, opened server-side; a chat with an unreadable or
  malformed message is skipped; a person's reply that is only a file or picture counts as a reply) for a Mico
  question (`asksThePerson`: a sentence-ending question mark in prose, never inside a link, a whole Markdown link or
  image, or code, indented code included) left unanswered
  2 h or followed by a topic change, plus marked items older than 3 h. `claimOpenLoopsRun` claims the occurrence and writes run and day in one transaction;
  Run now (`queueManualOpenLoops`, nonce suffix `:manual`) never spends the day and starts nothing when nothing is
  open. A manual check started with a client nonce keeps its request digest after the admission instant
  and before `:manual`. Both reads look up that check first, scoped to the owner, Space, Mico and routine,
  even after the overlap window. Cancelled checks are excluded. Verify `open-loops.postgres.test.ts`.
  Runs carry `mycellios:open-loops:<botId>:<instant>`; they never replace a failure in Needs you or the sidebar
  and are never retried: an attempt that finds the run's `startedAt` already stamped (an earlier lease expired) ends
  it quiet before any reservation or model call. The check runs only on the server's Pi loop (`serverLoop`, no PC
  away check, presence or workspace; a Mico whose model is on its PC ends quiet). `prepareOpenLoopsTurn` runs before
  the turn and returns what it handed over (chats by newest message id with their chat path, item snapshots with
  title, status and `updatedAt`); before every model call (`AgentRunRequest.beforeModelCall`, compaction included)
  and again right before publishing, the executor checks the run's live lease (`liveRunLeaseWhere`, expiry
  included) and `recheckOpenLoopsTurn` (admission again, every handed chat still open and every item exactly as its
  snapshot, which only the turn's own writes advance); a failed read counts as a failure, and once either fails the
  turn ends quiet and posts nothing (a lost lease writes nothing). The completed `finalizeRun` carries `privateRun`:
  the live lease in the run update and `stillCurrent` (the same recheck with `lock`: handed threads, then items, `FOR
  SHARE` in id order after the destination thread lock) in the publication transaction; a change withholds the
  reply (run completed quiet, `withheld`, no notice). Known limitation: a topic marked Done or Not useful in the
  milliseconds between that final revalidation and the publication's commit can still get one reminder; nothing
  else is affected (do not hold a Needs-you decision lock across the publication: it deadlocked Run now). Quiet and failed finalizes and lease renewals of the check
  also require an unexpired lease. It passes at
  most 8 chats × 6 messages (a long message keeps its start and its end) and 5 listed items as escaped data. The
  runtime request goes through `privateTurnRequest` (`private-turn.ts`), deny by default: only its listed fields,
  no general history, checkpoints, quota waits, backups or model switches, work plan, steering or helpers, and
  `privateContent` (no session transcript, metadata-only telemetry); the tools sent to the provider are exactly
  `OPEN_LOOPS_TOOL_NAMES` (exactly `read_history`, `search_history`, `scratchpad_list`/`add`/`update`; no memory
  recall and no personal memory). The executor runs its scratchpad tools itself: validated from the request first
  (`openLoopAddRefusal`/`openLoopUpdateRefusal`), never journaled, each write in a transaction that holds
  `holdsLiveRunLease` (run row lock, clock read after it). Add: one-line titles that say something besides the
  marker, always marked, no notes, status open; update: only marked items, title or open/parked, never notes or
  done, compare-and-set on the snapshot its model saw (handed items, `scratchpad_list` or its own writes), never a
  fresh read. Pi makes one HTTP attempt per call (`maxRetries: 0`, no transient retry, restart or length recovery;
  tool results still get their next call), sends `cacheRetention: "none"`, gives tool events local ids and keeps a
  response id only in a provider's own format. Its reply is bounded by `boundOpenLoopsReply` (five list items,
  1,200 characters, links only to the chats it was given; exact `NO_RESPONSE` stays silent).
  Topics left open (same switch and setting, no migration) are open loops titled `OPEN_LOOP_TOPIC_MARKER` (`↺~`):
  the standing rule adds one when the person moves on from an unresolved problem (with a negative list for offers,
  "drop it", small talk and solved problems); `keepOpenLoopKind` keeps each kind on rewording. The passive lists
  count them forgotten after 12 hours and ignore them after 7 days (`openLoopForgotten`, the Needs-you SQL).
  `eligibleTopicItems` hands the check at most 2 open topics, oldest first, untouched at least 12 and less than
  48 hours (in SQL; any edit restarts the window), unless `forgottenEntrySetAside` (Done, Not useful or held on
  this Mico's current forgotten entry, read for that Mico only under the switch passed in). The check's
  scratchpad context, `scratchpad_list` and `scratchpad_update` see only those topics (`scratchpad_add` refuses
  `↺~`; `scratchpad_list` leaves unhanded topics out in the read, before its bound), and its prompt keeps 5 items
  overall, never repeats a recent reminder and never promises later work. A check never runs a saved taught skill.
  Rewording a marked item outside the check compare-and-sets on the title it read, so a marker the person removed
  meanwhile is never restored; a title the marker makes too long is cut between whole graphemes. Nothing is written to a topic
  on delivery: do not reintroduce reminder records in notes or a publication hook (removed after review rounds
  found races, forgery and length edge cases). Check runs always use `OPEN_LOOPS_PROMPT`, never the routine's
  stored copy. Known limitation: routine history cannot open the person's other conversations, so the prompt
  asks only to check what its tools show and to stay silent when unsure; do not widen history access for it.
  Every failure (missing
  model and preparation errors included: the setup catch neither logs the error nor requeues) records, logs,
  notifies and escalates only `PRIVATE_TURN_ERROR` (no failover, automatic recovery or retry), a restart saves
  nothing to resume, and the turn schedules no memory review. A completion notice follows the routine's `notify`
  and carries only `OPEN_LOOPS_NOTIFICATION_BODY`. Its Credit reservations carry
  `runLease`: `reserveModelCredits` re-reads the run's status, owner, fence and expiry under the run row lock in the
  same transaction (account first, then run) and throws `RunLeaseLostError` otherwise. No connectors, the
  4,096-token ceiling, and it ends quiet without Credits; `NO_RESPONSE` is consumed in Run now too. With the switch
  off, `openLoopsStatus` answers a fixed state without any query, `openLoopsWork` reads nothing and finds nothing to
  run, and Run now is refused before any read. `scratchpad_list` returns at most `SCRATCHPAD_TOOL_LIST_MAX` (100) items,
  marked `truncated` beyond that; other readers of the list are unbounded as before. Check core
  `open-loops`, adapters `open-loops`, `executor-readonly-approval` (open-loops turns), `executor-agent-tasks`
  (standing rule), `needs-you`, `scratchpad-tools`, API `open-loops`, web `OpenLoopsSettings` tests;
  `open-loops.postgres.test.ts` needs `VERIFY_DATABASE=1`, also as a role without superuser or BYPASSRLS.
- Fresh routine sessions receive only a bounded, redacted historical handoff from
  their owned routine thread. Respect its first readable sequence, omit system
  messages and unrelated chats, and treat history as data rather than approval.
  Verify routine-context and native/Pi runtime continuation fixtures separately
  from live-provider inference.

- Native companion windows stay hidden until their own main renderer acknowledges
  the populated first frame. Keep background painting enabled and showInactive;
  never focus another app or broaden the companion bridge to fix visibility.
  Resolve window icons from packaged dist/assets as well as development assets.
  Development Electron uses a separate Windows AppUserModelId ending in .dev;
  keep the packaged upgrade identity unchanged to avoid shortcut/icon collisions.
  On Windows, the existing Koffi fallback may mark only the companion's own HWND
  topmost, without moving, resizing or activating it. Keep this native call fixed
  in the main process. Verify floating-window, desktop-companions,
  companion-renderer, window-icon and floating-chats tests.

- Guest chat (specs/guest-chat/spec.md at the repository root) replaces the sign-in
  redirect on the bare `/` and `/app` routes
  (hosted `/agent` redirects there), of an ordinary browser tab when the coordinator's
  `/mobile/v1/guest/config` reports it enabled; deep links, Desktop, the Android host,
  native WebViews and installed PWAs keep sign-in. `GuestEntry` shows the ordinary Shell
  in guest mode (`/app` and `/app/<mico>`): `lib/rpc.ts` sends every call to the
  browser-local `lib/guest-rpc.ts`, never the Agent API, and a speculative startup
  bootstrap is never taken. Account features stay visible but locked by `lib/guest-lock.ts`
  (locked unless `data-guest-allowed`; new controls are locked by default) and open the
  account offer. Text only: one Mico, no files, tools, model picker or saved history; the
  whole transcript stays in sessionStorage and travels with each turn, the nonce in
  localStorage. Render replies without images (`withoutImages`), favicon lookups off.
  A turn never hangs: resume a pending message with its key, one quiet same-key retry,
  30 s heartbeat silence ends in a retryable error kept in the thread snapshot. The Dev
  proxy forwards only the guest cookie on guest paths. Verify guest-chat, guest-rpc,
  guest-lock, GuestEntry, App and event-demo-proxy tests and
  `npx tsx scripts/verify-guest-chat-ui.ts`.

- `/demo/<event>` is a bounded public guest surface, outside the normal SessionApp
  gate. Keep its coordinator cookie scoped to `/mobile/v1/demo/<event>`; the Dev
  proxy forwards only this cookie and strips all Agent cookies. It never creates
  an SSO session or exposes supplier keys. An operator-keyed handoff may create
  an isolated temporary Agent profile in the normal panel, retaining the same
  native grant and guest. Each guest receives the idempotent ten-role demo company
  once, with fixed free welcome messages and one shared wallet/connection. Preserve
  existing Mico ids, edits and archived roles on repeat admission; never start
  greetings, delegated work or additional credit grants from provisioning. Its tab header selects only its separate HttpOnly
  cookie; expiry and worker admission are enforced server-side. Guest balance and
  Play/Pause stay in the normal sidebar. Refresh the authoritative wallet after
  live terminal chat events with bounded reads, never client-predicted debits or
  balances. Keep the visible guest heartbeat read-only while SessionApp is open;
  never reenroll or start inference from polling. The presenter receives pseudonymous telemetry only. Its live count and grid show
  current presence or connected work, not cumulative admissions; hide stale live
  state on read failure. Keep inference totals separate from online attendance. The presenter mycelium is
  an illustrative peer mesh with stable ordinal positions, never measured routes.
  Only real working state animates traffic; pause visual motion independently of
  compute, and respect hidden/offscreen/reduced-motion states. Verify its focused
  layout/component tests and `scripts/verify-event-demo-presenter.mjs`.
  Preserve stable message IDs, read-only recovery and explicit opt-in for the
  small browser model test. Never portray managed DeepSeek chat as browser work.
  Verify event-demo client/proxy tests and actual mobile/desktop guest/presenter
  browser fixtures, plus the separate pinned-model inference qualification.

- ServerConnections stores only device-local connection metadata. Native reads
  and edits require the owned main frame; labels/colors never edit a remote
  server identity or grant administration. Preserve the native work/draft/call
  switch guards and origin-specific sessions. Browser connections open a separate
  tab without an opener, account data or credential copying; require HTTPS off
  loopback. ServerConnectionDialogs lives once in Shell, outside responsive rails
  and menus: preserve unsaved edits on resize, clear on account changes and fence
  late closes by request ID. Current-server notification actions use the existing
  authenticated account policy, preserving Mico overrides. Do not represent
  Space ownership or a deprecated deployment owner field as server administration.
  Shared server capabilities require their own authorized backend implementation.
  Desktop switches and adds servers inside the app (`servers.connect`): the same probe, open,
  persist and rollback as setup, but a failure keeps the current window and the app explains
  it; the setup window is for first runs and recovery only. Development launches forget earlier
  loopback ports; the managed local installation stays.
  Verify server-connections/dialogs, native directory/IPC and setup/preload tests.


- Supermemory reads both container namespaces and writes new memories under the
  Mycellios prefix. Purge both prefixes for the same explicit history generations
  and leave durable memories untouched. Check the focused Supermemory adapter
  tests. Preserve dual reads and purges in any rollback once new writes begin.

- Local memory keeps existing Markdown documents/revisions. General notes are owned
  by user and Space; Mico notes span that Mico's conversations; task notes require
  the current main/task thread and use a tasks/<thread>/ path. Isolated scope excludes
  general notes in context, search and tools, including inherited Space defaults.
  Messaging channels must never receive personal memory tools or background reviews.
  Essential selection is revision-guarded and capped at 8 KiB per scope; searchable
  memories use local lexical relevance and bounded snippets, with no embeddings.
- Discord (specs/discord-messaging/spec.md) mounts from DISCORD_BOT_TOKEN without a new
  dependency; only the API process opens its gateway (pollInboundMessages), receiving DMs,
  @-mentions and replies to the bot without privileged intents. Keep stateless thread ids
  (`discord:@me:<channel>`, `discord:<guild>:<channel>`), bot/webhook/system filtering,
  replay dedupe by id, `allowed_mentions.parse: []`, 2000-character splits and token-free
  errors and logs. People's own bots (specs/agent-discord-channel/spec.md, phase 2) add one
  gateway per installation in the API only (DiscordInstalledGateways), scoped with
  scopeMessage as `discord~<installation>:` threads and `<application>:<user>` addresses;
  installationBotOnly rooms use channel approval, never TeamChat. /link, /new and /stop
  come through the signed Interactions endpoint and act only on the caller's linked Mico.
  Unscoped `discord:` threads and plain addresses stay with the deployment bot; never
  connect its token as an owner's bot. Verify discord-messaging and discord/ tests
  (discord-phase2) against DiscordEmulator; never call Discord.
- Settings → Proactivity shows automatic follow-ups, Connections and Alerts. Load source options
  only inside Connections. Show pending suggestions when present. Keep priorities, frequency and
  selection of eligible Micos internal. `User.micoDefaults.followUps.enabled` pauses automatic
  reviews and delivery without rewriting individual routines. Recheck queued work and discard stale
  results. `followUpAlerts: false` mutes notifications independently of review and quiet hours.
  Each eligible Mico reviews only its own private chat under the shared limit and reserve. Preserve
  legacy selections. First explicit private chat consent (`connectChat`) pins the Mico for private
  drafts and linked sources without silencing the others or granting mailbox or draft access.
  Store `linkedChat` and `includeOtherMicos` in the encrypted journal. Only the pinned Mico may use
  those sources and drafts. Selecting an active personal account requires exactly one matching account from
  read-only metadata discovery. Recheck the revision, grant and approval rules before pinning it.
  Combine private pending lists in memory only, across owned Spaces of the active session.
  Web and Desktop can include saved HTTPS servers with an independent matching session.
  Route feedback, pins and restores to the source Space with its own revision. Keep pins
  account-scoped by Space and offer. The newest v2 follow-up profile carries the master
  switch, topic choices, alert hours, zone and mute between authenticated hosts for the same
  email. Prefer pause and then mute on ties. Preserve the hours-only protocol with mute and
  zone for older hosts. Validate the receiving user and revision. Never sync contact consent,
  source grants, budgets or chat contents. Mobile keeps a single profile in secure storage
  between server switches, verifies the active account and clears the profile on sign-out.
  Check follow-up-sync, follow-up-origins and suggestion-toasts tests.
  Keep the latest delivered private batch first for one hour, then pins, upcoming deadlines,
  missed deadlines and undated work. Rotate equal priorities between hosts. Recompute on
  expiry, including snoozes, without polling. Only a successful delivery marks a batch.
  The proactivity_items tool belongs to an active owner's private chat turn. Only the selected
  Mico with permission for other Micos can include their eligible plans in that Space.
  Recheck the owner message, lease, version, evidence and scope before a named action.
  Manual completion, dismissal and two-hour snooze never perform the underlying task.
  Check proactivity-items.test.ts and proactivity-items.postgres.test.ts on isolated PostgreSQL.
  Verify Settings on desktop and mobile with `scripts/verify-proactive-notices-ui.mjs` (`--hub` for
  the proactivity section alone). Only match the owner's own
  private plans with that Mico, recheck current sources before delivery and
  keep drafts editable locally. A mailbox needs separate consent, an authorized
  proactive look and the selected Gmail connection. Check the original recipient,
  unique reference or unambiguous subject, Sent and latest thread before
  suggesting a next step. Inbox scanning and AI drafts require separate opt-ins.
  Keep provider content out of model input. Drafts share the existing managed
  review and its spending limits. Use a pinned personal Composio account or
  an explicitly enabled shared connector for mailbox and GitHub reads.
  POST /api/v1/bots/inbox-signal accepts a revocable bearer and Idempotency-Key
  solely to wake a check. Never log credentials or trust the body as evidence.
  Only watch private owner-linked PRs (five, seven days). Recheck the current
  head and failing suites before notifying. Verify webhook, shared-composio,
  assistance and follow-ups.postgres tests after changing these paths.
  Never send a draft or close a chat plan from email. Keep assistance state in
  the encrypted review journal, isolated from review cursors and shared spending.
  Read the account alert timezone from `User.micoDefaults.followUpZone` first.
  Fall back to the encrypted journal for legacy preferences. A change of primary
  Mico must not overwrite the account's saved alert profile.
  Keep up to 24 references to the nearest open deadlines in the encrypted
  journal. Recheck the original message, its hash and current permissions even
  when it falls outside the recent-message window. Never restore deleted text.
  Keep the private notice generic and bound to the current owner, Space and
  unread message. Opening Follow-ups acknowledges only the displayed notice.
  Background Desktop notifications use the same claim and open only the
  validated Follow-ups destination in the matching Space. Keep stopped types
  disabled until reset, independently of the 14-day feedback window.
  Manual Gmail checks reuse the same read-only job and consent checks. Verify
  both quotes before accepting a model-assisted conflict in the existing review.
  Test assistance policy, owner isolation and Proactivity settings alongside
  the existing private follow-ups checks.
- Private follow-ups use separate memory.review jobs after one idle minute
  in the owner's main chat. Keep negative review generations separate from
  memory and skill cursors. Share the automatic memory budget and encrypted
  journal. Review up to 12 messages per batch without a daily batch quota.
  Pace each private chat and provider connection independently. Collect for
  one minute (15 for the primary), then 15/60 minutes after 2/3 quiet reviews.
  Reset on useful changes, decay one step every two idle hours and expedite
  deadlines, corrections and replies. Never extend a pending collection window
  with a later message. Keep Credit reservations and spending caps. Group up to three due
  reminders by urgency. Space ordinary alerts across the owner's Space according to recent
  unanswered contacts, deadline and quiet hours, without a daily count limit. Opted-in primary suggestions
  use adaptive timing within alert hours and deduplicate each offer across
  retries. Consider unprocessed messages up to seven days old. Use the server zone until the device supplies one.
  Respect pauses, notification preferences and MYCELLIOS_FOLLOW_UPS=false.
  The immediately preceding completed private Mico reply provides up to 400 redacted
  characters of context only. Recheck it before purchase. Only owner messages ground plans.
  A same-owner peer result can close one matching plan with its settled request receipt
  and unchanged source. Never use a status update or another chat as evidence.
  follow-up-result.ts accepts only closed Spanish/English paraphrases of the whole
  result with the same object; keep negation, future, failure and ambiguity open.
  Keep one previous version per plan in the encrypted cursor. Check both sources,
  private scope, current version and pending reviews before undo or reopen. A handoff
  retains the ID and drops stale drafts and deadlines. Ignore receipts from before
  a restore. Group up to three verified due plans into a private check-in without
  an extra model call. Check follow-up-policy, follow-up-context, follow-up-result
  and follow-up-deliveries.postgres alongside the review tests.
  Before quoting, a cheaper AntSeed text sibling may be selected within the same
  vendor and connection. Never reroute a submitted request. Use local rules for
  explicit plans if a paid review is unavailable. Only authorized proactive looks
  can cross-check connected mail and up to five owner-linked GitHub PRs. Verify follow-up-policy.test.ts and
  follow-ups.postgres.test.ts on isolated PostgreSQL with owner RLS enabled.
- memory.review runs outside the answering turn after 20 turns or 15 idle minutes
  with at least three new user messages (configurable/off). Archiving an owned
  conversation makes an otherwise eligible review due immediately with the same
  three-message minimum. Check for pending deletion before submitting a review
  and take the source thread lock before applying facts to defend against
  a concurrent delete or context change. Use only the Mico's
  existing first-party model with a verifiable Credit quote; no unpriced fallback.
  Defaults reserve at most 0.01 Credits per Space/UTC day, 0.002 per review. Claim
  worst-case cost transactionally before a single paid POST, retain uncertain
  reservations and reconcile the same key without replay or payer/model switching.
  Review snapshots/results use Space content encryption and owner RLS; automatic
  changes must respect user-controlled notes, edits/deletions and context resets.
  Verify scoped memory/review/UI tests and scripts/verify-local-memory-db.mjs
  (MEMORY_TEST_EPHEMERAL=1 inside disposable Linux CI; local uses an isolated DB/role
  on project-preview, never live memory). Keep full suites paused.

- Web entry keeps its React root in HMR data and disposes entry listeners on
  replacement; never create a second root on the existing container.
- On Desktop startup, a bundled official cloud page that never mounts can retry
  once on the original HTTPS protocol in the same native session. Preserve
  explicit local renderers, self-hosted servers and connection-switch behavior.
  The packaged renderer's scheme handler is suspended while a main window is
  outside its origin/basePath (`renderer-interception.ts`): proxied sign-in pages
  fail Cloudflare Turnstile with 600010. Never proxy /oauth/consent or OAuth pages.
- If the entry module stalls, only the original web startup screen may offer
  manual reload after 15 seconds. Keep callbacks, native hosts and mounted
  forms out of this recovery path. Check startup-reload and auth-lifecycle.
  Keep the external bootstrap ahead of the production chunks. Verify Zod
  starts without probing eval under the web CSP, including on a cold load.
- Cold-start session/bootstrap/navigation reads use startup-fetch with a 15-second
  deadline so a stalled connection reaches existing retry/error handling. Preserve
  caller cancellation and keep auth writes, paid requests and event streams outside
  that deadline. Web opens directly with the saved or browser locale. First-time visitors can request the picker with ?chooseLanguage=1 on /sign-in or /app. Qualify Desktop first language entry and returning-user Settings navigation.
- While route or panel content first loads, reuse the kit's Skeleton through
  LoadingSkeleton with the destination's layout. Retain populated content during
  background reads and preserve errors, empty states and in-progress actions.
  After the usable shell paints, Desktop preloads the Settings overlay and mounts
  the resolved component directly. Hosted web warms the built Settings module with
  a modulepreload link so a failed background request cannot trigger chunk recovery.
  Keep the cold-open fallback and user-initiated recovery. On mobile, mount recent
  transcript rows before earlier batches and preserve jumps, unread markers and
  reduced-motion behavior across menus, conversations and Settings.
  Keep the mobile workspace drawer's open state in the sheet so opening it does
  not rerender the conversation shell.
  In the iOS Home Screen app, share the top safe-area clearance with portaled
  settings and navigation, and use dim overlays and direct conversation/Space
  navigation to avoid full-screen blur and transition captures.
  Cache system fonts for the renderer session and refresh conversation voice readiness
  on successful Voice edits, independent of section navigation.

- Desktop navigation keeps server connections in the narrow rail footer and the
  active workspace in the sidebar header. Keep server management out of the
  desktop workspace picker; mobile retains server access in its navigation menu.

- Instructions for all Micos are owner-written account Mico defaults
  (accountInstructions, at most 4,000 characters, JSON column, no migration), never
  per-Mico overrides or a model tool. mico-behavior.ts delivers them in every run as
  an <owner_preferences> block; the Mico's own instructions and the current request
  win on conflict, and they never authorize approval-gated actions. The Settings draft
  survives subviews and failed saves and uses the shared leave guard. Verify
  mico-settings, mico-behavior and MicoBehaviorSettings tests.
- Mico response style (natural by default, or classic) is stored in account
  Mico defaults and delivered on each run. Checkpoint resumes use current supplied
  instructions, preserving visible history/tool results and dropping old signed
  reasoning when the system prefix changes; never replay completed effects.
- Everyday Mico replies use the shared compact policy in
  `packages/adapters/src/conversation-style.ts`. Deliver it with each run through
  `mico-behavior.ts` and refresh its known legacy paragraph on runtime resume,
  preserving user instructions and tool guidance. Both styles and the small local
  prompt share ADAPTIVE_REPLY_GUIDANCE. Default to one short sentence under 25 words
  for simple questions. For status, give known facts and pending work, skipping
  unrequested procedures unless essential. Explicit requests for detailed
  work override the default. Keep approvals, costs, failures and unfinished work
  visible; never enforce brevity by truncating replies or lowering output limits.
  Check the focused conversation-style/Mico behavior tests and provider delivery
  fixtures; a fake provider verifies delivery, not a live model's compliance.
- Mico replies follow the reference app's natural/classic behavior. The reference app is PolyForm
  Noncommercial: use it as a behavior reference only and write every prompt, label
  and line of code in our own words. Pi repeats the natural first-line rule as a
  `<mycellios_turn_style>` block before each user turn (not for scripts, silent runs
  or compaction). Delegated work answers with DELEGATED_RESULT_FORMAT (Status/Result/
  Evidence/Unblock). A requester must read a document or its returned contents before
  reporting a review. Recover a missing copy within the original authorization before
  asking the owner. Automatic returns hold back tool-opening prose and allow one
  useful interim note. The closing fallback reports known execution states and
  leaves the original reports in their cards. Check executor-delegation-reports and
  conversation-style for the return flow and saved style refresh.
  For chat and work returns, the person's request sets the response language.
  The interface locale is a fallback. Preserve explicit output-language requests
  and keep a delegated closing reply focused on the result or required action.
  Localize the closing reply's headings and field labels in that reply's language.
  A language requested for a teammate's deliverable applies to the deliverable.
  The Spanish field-label fallback covers the three-row title, date and target
  report even when it has no introduction. Keep literal quotations intact.
  In natural style the web transcript (`lib/natural-turn.ts`, MessageView) shows the
  notes written between steps as small action-free lines without filler or repeats,
  one merged steps summary, then the complete answer; a live answer is held until the
  turn completes, and a finished turn with nothing after its last step answers with
  its latest note. Durable progress messages skip filler and repeats
  (isRedundantProgressNote) and carry `progress: true` (from the user-progress
  nonce) so natural style draws them as action-free notes. Classic keeps the earlier
  transcript. Between answers, everything that needs nothing from the person folds
  under one "In the background" line on every width (background-activity-groups): ended
  routine runs, informational Mico updates with their files, free backup-model switches and
  natural standalone activity. The line counts its files and, in red, its failed runs. Keep
  paused runs, requests, paid switches, answers and their files, and active waits out of that
  fold. Other consecutive Mico receipts can share
  one "N messages with …" row (peer-exchange-groups). Natural style can include
  interleaved historical activity after the first receipt. Answers, alerts and unread
  boundaries end the group. Expand the group before targeting the actual message
  on a jump, including the first member. Pi and
  native runtimes both repeat the turn-style reminder. update_work_plan becomes a
  `plan` block leading the final message (PlanDisclosure: folded "{done} of {total}
  tasks done"). showPlan is on unless saved off. With no saved planAutoStartSeconds
  (Settings "Right away" sends 0, which the API stores as unset so older servers still
  read the row) the plan never holds the work: the Mico puts it in its plan tool and
  starts, and acknowledge_request is not offered. Only a chosen wait gives direct user
  runs `acknowledge_request`: a
  pausing ask with a `plan` field, fixed start/alternative/cancel answers and a
  server `plan.autostart` job after the owner's planAutoStartSeconds (5-60; null
  waits for a person) that answers only through the fenced commit with the internal
  autoStart flag, never from client input. reconcilePlanAutoStarts restores lost jobs.
  update_work_plan also travels on agent.tool.called so the live task list stays open
  (withLivePlan in web and core projections). The Android host and PWA use the web
  transcript; the legacy Expo preview shows plan-card steps on its ask card.
  Unknown run errors show their own text only when short and not technical or vague;
  WORK_INCOMPLETE has its own sentence and kind `incomplete`; the composer shows it as
  a neutral status whose only action writes an editable follow-up into an idle, empty
  composer (never sent, details folded). No model picker or failed-run replay there;
  quota, credit and model errors keep theirs. Offer model changes only for model-related
  recovery. Show a readable reason from a routine once as a neutral outcome.
  Notifications use notificationLead (whole
  leading sentences, 200 characters). A turn whose runtime sends nothing for
  RUN_STALL_MS (15 min; RUN_STALL_IN_TOOL_MS, 60 min, inside a tool, a background wait
  or a helper) fails with runStalledError (kind `stalled`) through the ordinary
  failure path: aborted, notified, released, never replayed. Pauses, a PC-routed turn
  before its first event and native slot waits (isNativeProcessWaitText) have no limit;
  the lease owner runs it, so no singleton is involved. A person's newest turn that
  stopped, stalled or failed before writing anything shows "ended without replying"
  under their message (endedWithoutReply); background and Mico-to-Mico turns never do.
  Verify natural-turn, message-view,
  peer-exchange-groups, PlanCard, plan-card, user-progress, run-error,
  markdown-plain, conversation-style, bot-messages, runtime-stream, executor-stall,
  ended-without-reply and transcript-ended tests.

- The Hifa Store library unifies hosted static apps and fixed Desktop app launchers.
  Hifa Store is available by default for the independent app launch.
  `VITE_MYCELLIOS_HIFA_STORE=false` explicitly pauses it, retaining the disabled
  navigation and direct-link placeholder without mounting HostedWebs. Preserve
  independent Integrations/Micos/Skills sections and the separate routine and
  workflow gates. New app implementations ship as independent static bundles,
  outside the host repository, through the existing owner-scoped publication API.
  Verify hifa-store and MarketplaceWorkspace tests. A published revision may carry
  only owner-granted `downloads` (`allow-downloads`) and `storage` (host data
  bridge, no header) capabilities; never add `allow-same-origin`, popups, forms,
  navigation or device permissions to hosted content. App data stays in
  `hosted_web_data`, scoped by the host to app/user/Space/preview; the bridge must
  answer only its own iframe. Draft saves, Mico edits and restores record encrypted
  snapshots in `hosted_web_snapshots` (newest 50); restore never publishes.
  Large app files (`files`) stay unavailable unless the operator sets
  MYCELLIOS_HOSTED_WEB_FILES_ENABLED=true with object storage; never local disk,
  never raise the 25 MiB/250 MiB defaults, keep tombstone cleanup for every delete.
  Check hosted-webs capabilities/bridge/DraftHistory tests and
  scripts/verify-hosted-webs-db.ts on embedded PostgreSQL.
  Routines UI is also available by default; `VITE_MYCELLIOS_ROUTINES=false`
  explicitly pauses it. While paused, keep rail/overflow entries visible with
  Coming soon, gate direct routine links/editors before mounting them, and show
  the same notice in the computer panel. `?routine=` links (Schedule, search)
  resolve through `lib/routine-link.ts` and open the editor that the computer panel
  and Routines page open (`?routine=new` is a new draft). Preserve saved routines
  and backend scheduling either way; this is a UI gate, not a cancellation of
  existing jobs. Verify RoutinesAvailability and routine-link tests.
  Workflows uses the same opt-out pattern: `VITE_MYCELLIOS_WORKFLOWS=false`
  explicitly pauses it. While paused, gate direct workflow links before mounting
  WorkflowWorkspace and keep navigation visible with Coming soon. Preserve saved
  workflows and backend execution either way. Verify WorkflowsAvailability tests.
  Marketplace has no workspace-rail or More-menu entry, including the unpinned
  footer fallback. Preserve its routes/features and legacy pin preferences;
  a saved Marketplace pin must not restore a visible navigation entry.
  Use marketplace/StoreAppHeader for app titles and the return to Hifa Store;
  keep unsaved-work guards on that return action. Estudio IA distinguishes a
  disabled service, missing account connection and temporary catalog failures;
  catalog retries only discover models and never submit generation or checkout.
  `MYCELLIOS_MEDIA_STUDIO_ENABLED=true` enables only the authenticated media proxy;
  project-local sets it explicitly. Catalog admission, quotes, reservations and
  settlement remain on the canonical user's Credit wallet. Never substitute a
  personal provider key, fixture model or operator-written price for admission.
  Respect the configured AntSeed upstream without a fallback to OpenRouter.
  Public network advertisements do not authorize paid media: the gateway's own
  key scope, enforced supplier bounds and complete attributed receipts must qualify.
  Render all catalog entries through marketplace/StoreAppCard so cover, title,
  description and footer geometry stay shared; keep secondary actions in menus.
  Estudio IA is a catalog app; reserve the Store toolbar for Crear app. Keep its
  explicit price confirmation and hide recharge when no usable catalog is loaded.
  Keep their execution boundaries separate. Cadencia and Desktop launchers share
  the directory; legacy cover artifacts remain private to their account/Space.
  Cover editing belongs inside the creator's app editor, never on Store cards.
  Built-in apps expose no user cover editor. Community covers use one validated
  raster file in the encrypted draft and become public only through the existing
  immutable publication pointer. Keep creator/Space checks in every write path,
  including legacy appCovers.set; an artifact ID never grants public access.
  A community list failure must not hide browser-local tools. Owners upload bounded static
  files, edit encrypted account/Space drafts and explicitly publish immutable
  revisions. Preserve mandatory `sandbox allow-scripts` response headers without
  same-origin privileges on documents, assets, errors and previews. Public DTOs
  omit account identity and private source; preview capabilities expire and
  recheck membership. Relative directory links must preserve `/agent` routing.
  Keep unsaved editor source in the existing account-scoped memory cache across
  internal navigation, and retain web/Desktop update guards until it is saved.
  Verify hosted-webs admission/template tests, editor-state/composer/update tests,
  `scripts/verify-hosted-webs-db.ts` and actual browser file/module isolation.
  App authoring uses a persisted owner/Space-scoped Mico and independent task
  conversation. app_read/app_write resolve from the actual run and binding;
  recheck membership, assignment, bot and run before accessing the encrypted
  draft. CAS prevents lost edits. Reassignment revokes prior access; tools never
  publish. A Mico delegated from the bound request reaches the same draft only
  through its exact live started child run (specs/mico-team-build/spec.md); paused,
  stopping, cancelled or archived work and other requests are refused. Optional
  per-file expectedFileSha256 lets teammates write different files concurrently;
  site:<file> delegation resources serialise teammates on the same file. Reuse thread streaming and TaskComposer; preview follows saved draft
  versions without overwriting dirty manual edits.
  Local qualification is not public production publication.
- Demo Studio is an ordinary hosted-web bundle (declares `video`, `downloads`, `storage`), kept as data in
  the database and published by its owner through `webs.save`/`webs.publish`; its source lives outside this
  repository (`hifa-apps/demo-studio`, with its README and `publish.mjs`) and there is no trusted first-party
  React app, catalog card, `?app=demo-studio` route or `VITE_MYCELLIOS_DEMO_STUDIO` any more. It records through
  the `video` capability (`apps/api/src/hosted-webs/video.ts`, `webs.video.*`), which is on only when
  `MYCELLIOS_HOSTED_WEB_VIDEO_ENABLED` and `MYCELLIOS_DEMO_VIDEO_ENABLED` are `true` and Credit media is on
  (`MYCELLIOS_MANAGED_APPS_ENABLED` or `MYCELLIOS_MEDIA_STUDIO_ENABLED`); otherwise `use("video")` is `null`.
  Rules for `video`: viewer role `interact` or more and a known viewer (never public-only visitors; the editor's
  preview never offers it: `use("video")` is `null` without the host's price-card handler); every request is validated with the Mico
  `make_demo_video` schema (`demo-video-gateway.ts`, the one door to `/managed/demo-video/*`, called with the
  viewer's own Mycellios key) before a credential is read; a price card whose app stopped listening (reload, unmount, deadline) is dismissed and never charges later; status reads are rate-limited; the page can quote, record, read status, fetch the
  MP4 (at most 11 MiB), list and release, never choose or see a purchase key or quote token. The host asks
  once per app (consent key `video`) and then shows its OWN price card for EVERY recording, never remembered
  and never drawn by the app (`confirmRecording`); a quote that expired while the viewer decided is renewed and
  the viewer is asked again only if the ceiling rose. The server mints `crypto.randomUUID()` per recording and
  saves it, the exact request and the quote token BEFORE execute, in the viewer's per-app data rows under the
  reserved `_mycellios/` prefix (no migration; the page's own `storage` cannot touch it), so another device or
  a reload recovers through `video.list()`. The execute is not tied to the browser connection. A missing status
  re-sends that same execute once while the quote is valid (never while one is in flight in this process), then
  keeps reading status for a 3 min grace window before it counts as never submitted; it never creates a second
  key or purchase, and `done` (release) is sent only when the page asks, never on fetch (the service keeps the job
  24 h). Limits: 3 unreleased recordings and 4 starts a minute per person and app, 100 000 screenplay characters.
  Verify hosted-webs `video`, demo-video-gateway and demo-studio-bundle tests, the bridge, consent and runtime tests.

- Contribution-funded network speech uses deployment-owned
  MYCELLIOS_NETWORK_SPEECH_IDENTITIES and the scheduler's authenticated pinned-edge
  policy. Keep placement out of HTTP input, refuse missing/invalid placement before
  inference, and never fall back to legacy CPU replicas or another funding source.
  Qualify real WAV output, the debit, provider transfer and balanced settlement;
  an advertised model or completed job alone is not economic qualification.
  MYCELLIOS_ANTSEED_SPEECH_USER_ID opts a single account's network voice into
  managed Kokoro. Keep the existing voice choice, verified WAV envelope, capped
  account charge and no automatic retry of an unsettled request. An explicit
  managed_model_unavailable quote refusal can use qualified native Kokoro with
  the same contribution-credit funding and configured speech identities.
  MYCELLIOS_ZONOS_SPEECH_USER_ID enables the Ximena pilot for one account's
  Spanish network replies. Select it only from the coordinator's qualified,
  priced availability before submitting the clip. Keep Kokoro as the default
  selection when ZONOS is unavailable and preserve an explicit AntSeed choice.

- Conversation pending sends are local presentation scoped to account/Space/thread.
  Match durable echoes by client nonce or acknowledged message ID, never by
  text. Keep per-file selection feedback and pending files scoped to the draft.
  Preserve the submission and file nonces for an unchanged retry across views,
  even while the next draft is edited. Keep mentions and skills with the draft,
  verify their current identities and block delivery from a view that cannot
  resolve them. Keep the routine attempt key with an unchanged scoped draft
  across reloads. Confirming a routine cannot acknowledge a group message.
  Keep pending task uploads scoped across workspace remounts.
  Keep browser files in memory only and clear them when the account or Space changes.
  Check upload-limit, composer-send-failure and the task and mobile picker tests.
  Send receipt message IDs are independent of event cursors; do not alter transcript
  ordering or use a colliding sequence number to infer acknowledgement.
  Coalesce only progress presentation to animation frames; reduce all events in
  order and update the authoritative reference immediately. Flush structural,
  terminal, navigation and preference changes without waiting for a frame.
  Sent bubbles travel from the composer text to their right-aligned destination.
  Use compositor transforms and remeasure only when the target or geometry changes.
  The same moving bubble follows the confirmed row with linear motion and the
  original deadline if it arrives mid-transition.
  New replies ease into view over 500 ms and keep their progress on confirmation;
  opening another conversation in the same view shows its history without motion.
  Preserve reduced motion and history scroll ownership. Loading an earlier page
  belongs to the current conversation visit.
  Short social messages in a direct person-started chat can receive a Mico
  reaction (react_to_user_message) instead of a reply. Keep two ordinary turns
  between reactions and never use one in place of an answer, plan or tool outcome.
  finalizeRun binds each stored reaction to the run's own source message; regular
  emoji replies stay visible as messages. Verify quick-chat-reaction,
  message-reactions and db events tests.
  Message links into folded routine history reveal the exact run, and completed
  natural replies retain visible symbols such as emoji. A failed run with an empty
  transcript shows its actual state alongside the composer recovery controls. Run focused
  composer/thread/pending/frame tests and
  `node scripts/verify-chat-fluidity.mjs --output=...` for actual browser components
  with synthetic delivery/progress. This does not measure a live model's latency.
- Chat routine mentions are a single owner- and Space-scoped summary read, triggered
  by the composer mention search. Do not fetch routine lists for the entire roster
  on chat entry. Check composer/query tests and `scripts/verify-routine-isolation-db.ts`.
- The chat task menu shares its in-flight and recent overview poll across chats in
  the same account and Space. Preserve the periodic refresh and the per-thread
  notification filter. Check the query-scope tests when changing this path.
- Production English messages with interpolated values must exist in
  `apps/web/src/locales/en/messages.po`; production macros omit development text.
  Verify compiled messages without a fallback in `i18n-catalog.test.ts`.

- MCP stdio launch arguments remain unchanged for the child, but explicitly named
  credentials must join output/error/log redaction. Omit tool names or schemas
  that contain those credentials rather than corrupting JSON Schema with replacement
  text. Verify `mcp-launch-secrets`, MCP connector and OAuth tests.
  Use the explicit MCP client scope in the browser request even if a 401 or
  resource metadata advertises a broader or partial list. Let the issuer
  validate that selection. Keep provider-specific refresh handling and owner
  consent. Match a browser callback to the initiating session before assigning
  its server. Keep each MCP popup in the original Desktop session, including
  the per-attempt UUID v4 name. Check simultaneous cards in message-cards,
  mcp-connect, window-open and the configured permissions cases in mcp-oauth.test.ts.
  Browser MCP authorization URLs have a 16,384-character budget after added scopes
  and parameters; resource/fetch URL limits and private-egress authorization stay
  unchanged. Auto Review accepts one complete flat verdict (optionally JSON-fenced);
  duplicate keys, surrounding text, unknown fields and malformed values require
  the existing owner-approval fallback. Verify auto-review and factory tests.
  Exception: in the person's own chat (trigger user), a new site whose review no
  checker completed is skipped without fetching (effect denied with a
  `skipped: auto_review_unavailable` result) and the Mico is told to continue and
  say so. A checker's ask, rules, mandatory approval and existing cards or
  approvals keep asking. Verify the executor-readonly-approval Auto Review tests.

- For signed Jarvis Dirección calls, bind MYCELLIOS_DIRECTION_SERVER_ID and
  MYCELLIOS_DIRECTION_CONFIG_FILE to one trusted worker assignment. Keep proofs
  per request and the private key outside the model, tool arguments and session.
  Verify the MCP connector, transport and OAuth tests before rollout.
- For JGym, sign the server-observed origin of the active turn separately.
  Only a private owner turn or a main-chat delivery verified again by Jarvis
  can edit. Verify a single main-chat script with the assigned OAuth server before
  using its text for JGym. Keep the webhook trigger, bind both delivery digests
  and the run on every call, and keep routine calls read-only. Direct and queued
  owner turns keep their private thread checks, including replies with attachments.
  For resumed JGym scripts, replay only private owner answers attested by the
  server's message update event.
  Match composer messages and the complete task prompt. Keep generated questions
  separate from owner answers and the external effect approval. Check events,
  thread-target, router, MCP connector and executor-readonly-approval tests.
  An optional `gym` mapping in the trusted worker file selects a separate
  local OAuth server assigned privately to Rubén. It contains only `server`
  and `connection`. Verify the dedicated Jarvis binding first. Keep Dirección
  on the original server and fail closed on an invalid private mapping.
- The MCP form accepts an HTTPS URL or one declarative HTTP server in
  `mcpServers`. Keep imported Bearer tokens in the masked secret field, clear
  them on destination changes and never submit on paste. Verify the overlay
  and the production Lingui catalogs before shipping.
- Account-wide MCP sharing requires explicit consent on the reviewed revision of
  an owner’s remote Account connection. Recheck owner memberships, organization,
  Mico and current grant for discovery and execution. A project-local slug wins
  even when disabled. Keep secrets in the source tenant.
  Within one Account or Project, `McpServer.allMicos` lets every
  Mico of the owner use the enabled server with all its tools, without a `BotMcpServer`
  row. An explicit assignment takes priority. With allowAllTools false and
  an empty allowlist, skip discovery and execution for that Mico, including
  cached routes. Use mcp.assignments.setAccess with the current grant identity and
  timestamp to change one server. Legacy list writes cannot remove exclusions.
  Removing an exception restores shared access in that Space only. New servers from the
  MCP form start shared, existing ones and marketplace apps start private. Never share a
  memory connection or a private-network server, and keep `mcp.servers.share` a flag-only
  write (no revision bump). Check `mcp-connector` and the MCP router and overlay tests.

- Tailscale connections use the optional private Linux gateway in `infra/tailscale`.
  Each user/Space/network owns a userspace device; never enable global private
  egress or join customer routes to the API/worker host. Require both the network's
  Mico allowlist and existing MCP/tool assignments. Revalidate cached sessions,
  membership, company policy and exact MCP binding at every request. Private OAuth
  origins require explicit per-MCP grants. Never share a private-network server
  with every Mico (`McpServer.allMicos`). Never fall back to public egress after
  a private connection fails. Verify tailscale contract/adapter, MCP connector/OAuth,
  gateway and deployment tests, `scripts/verify-tailscale-db.ts` and
  `scripts/verify-tailscale-ui.mjs`. Fixtures do not qualify real Tailscale consent.
  The gateway qualification workflow builds the exact Docker image and tests a
  real ephemeral Headscale-controlled Tailscale network. Its private MCP fixture
  listens only on peer loopback; `scripts/verify-tailscale-live.ts` uses isolated
  PostgreSQL and the actual Mico connector. Never run its fixtures on production.
  Headscale transport evidence does not certify Tailscale SaaS browser consent.

- The Micos list scrolls without a row limit. Restore or delete archived Micos and groups
  in Settings → Archived chats.
- All and Unread filter chats. Pending replaces the expanded desktop roster with
  the selected Space's questions, approvals, interventions and grouped failures.
  Open the selected decision on the right. Mobile, collapsed navigation and legacy
  `?view=activity` links keep the list in that panel.
  Bind replies to the selected Space, Mico, thread, run and message, preserving the
  central draft. Run history stays separate. Group active and completed delegations
  behind one disclosure. Mico rows open the main chat. Pending rows target the
  exact thread and pending run when known.
  Opening a row never submits an answer or takes control automatically. Conversations order keeps pins first
  across folders within each Space. Manual order restores the folder tree.
  Verify NeedsYouOverview, its catalog, auto-read and sidebar-chat-order
  tests. The local web fixture at `/e2e/fixtures/actividad.html` uses sample data.

- Settings edits the account and its personal Space. Model, voice and approval overrides
  saved on that Space appear only while active, with an action to return to the account
  defaults. Account data export lives in Settings → Profile.

- Shared channels follow specs/space-members/spec.md behind MYCELLIOS_SPACE_MEMBERS_ENABLED.
  Keep their transcript behind explicit channel membership and every turn restricted, including
  departure and share checks before model calls. Paid calls require managed Credits. The exact
  first-party Mycellios Free route is coordinator-metered and never creates an Agent Credit hold.
  Qualify with
  `node --import tsx scripts/verify-space-members-db.ts` on disposable PostgreSQL.
- People in Spaces follow specs/space-members/spec.md behind MYCELLIOS_SPACE_MEMBERS_ENABLED
  (off by default; MYCELLIOS_SPACE_MEMBER_LIMIT people, 20 by default). The owner or an admin
  of a Space other than Personal invites by email or a one-use link valid 7 days; store only
  the token's SHA-256 and keep the token in the link's fragment. Accepting runs as system,
  binds an email invitation to that verified address and adds a `member` organization and
  Space membership; the default-Space trigger joins owners only, so nobody reaches a Personal
  Space. Nobody removes or changes the owner; only the owner changes roles. A non-owner
  reaches only `spaces.members.*`/`spaces.invites.*`/`spaces.shares.*` and `sharedMicos.*`
  there (`assertSpaceRoleAllows`) and no route outside RPC: their own identity would read Space
  rows and spend the owner organization's Credits. Membership is read per request, so removal
  and leaving end access at once. Audit changes in `security_events` with names, never addresses.
  The owner or an admin shares a Mico (`mico_shares`, default none, chat level) with people
  or everyone; `sharedMicos.*` resolves that share on every call and runs as the Mico owner's
  tenant on the member's own side threads (`Thread.memberUserId`) only, never its main chat,
  settings or computer. Messages and runs name the member (`authorUserId`,
  `requestedByUserId`). Any run in such a thread is a member turn: Pi only, no computer,
  memory, reviews, connections, secrets, schedules, other Micos or backups, only
  `MEMBER_RUN_TOOL_NAMES`, and only hosted Credits; each paid call rechecks the share and holds
  against the member's UTC-day allowance under the account lock. The owner reads those threads
  but never writes, answers or marks them read; they stay out of the owner's counts and
  notifications. Unsharing, removal and leaving cancel the person's queued turns. Verify
  scripts/verify-space-members-db.ts and the space-members, executor-space-members,
  model-credit-observer tests. The web app has no surface for shared Spaces.
  The chat provider/model selection owns execution: saved API/OAuth connections
  use Pi automatically; installed account providers are selected in the same
  model menu. Do not expose a second Agent engine switch in Mico settings or
  select an unrelated CLI merely because a PC is connected. New Micos inherit
  the general connection unless the user selects an installed provider, except
  a new This PC Mico created with no model or engine: it starts on the first CLI
  in the order Claude Code, Codex whose sign-in that PC confirmed
  (localEngineForNewMico, specs/local-engine-default/spec.md), keeping the
  general model as its server fallback. Unknown sign-in, an older Desktop, no
  answer, OpenCode (no sign-in report) and idempotent spawnKey creates keep Pi.
  Existing This PC Pi Micos move once the same way (bots.adoptLocalEngine, called
  by Desktop per account/Space start): only idle ones (no active run or unfinished
  delegated work, checked under the bot row lock), recorded in
  bots.localEngineAdoptedAt so a later manual choice is never overridden, with a
  system note in the main chat. Verify local-engine-adoption tests, including
  local-engine-adoption.postgres.test.ts with VERIFY_DATABASE=1 against an isolated
  migrated database to check concurrent adoption and the return to a manual model.
  Conversational turns capture the resolved model, engine and owned connection
  before their first model call, with the Run lease fence. Resume uses that
  selection and rechecks credentials and native consent. A later turn reads the
  saved Mico settings. Native session changes carry conversation history into a
  fresh session in the same workspace. Verify executor-turn-checkpoint, the
  native runtime protocol and verify-message-queue-db on isolated PostgreSQL.
  The account catalog resolves expired managed metadata with one owned GET refresh
  and a reread of the canonical enabled list. Inventory never authorizes models;
  retain the shared deadline, native results and fail-closed price filtering.
  Model-read failures use the shared localized error text and explicit read-only
  retry, including the compact default-provider selector. Failed catalog/credential
  reads must not appear as an empty or disconnected provider directory. Recovery
  preserves open connection fields and scoped caches, reloads the role selector,
  and never connects/disconnects providers or changes the selected model.
  The chat picker offers explicit exploration of Mycellios credits beside personal
  providers. Exploration only changes the visible catalog; it must not connect,
  save a model, replay a run or switch payer. Model selection retains the same
  Mico, conversation history, memory and computer/files. Qualify the real picker
  with scripts/verify-builtin-provider-ui.mjs and persistence with
  scripts/verify-workspace-sync-db.ts; synthetic offers are not live billing proof.
  Sidebar subscription quota reads saved OAuth accounts and the authorized native
  Codex CLI through account/rateLimits/read. Recheck native account/Space grants
  before serving cached quota; forward only sanitized limit metadata, never CLI
  account identity or credentials. Keep stale measurements visibly unavailable.
  Codex model, effort and Fast preferences live in Bot.nativeConfig, separately
  from API model connections. Read the authenticated CLI catalog and validate
  the selected model/effort/tier again in the executing CLI. The persistent
  effort belongs only to native Codex models that advertise it. Use
  storeNativeCodexConfig and StoredNativeCodexConfigSchema for Micos and saved
  leases so older readers can ignore persistentEffort. A persistent model
  has a 25-hour silence limit inside a 26-hour Desktop transport cap. Keep
  tool and backup timeouts unchanged. Restart the model silence clock after
  a tool finishes. The clock marker before turn/start is not evidence of work
  for quota fallback. The Mico's autoContinue
  switch controls follow-up turns independently of the selected effort.
  Fast requests priority and switching it off explicitly requests default.
  Preserve those fields through
  Desktop dispatch and continuation turns; do not substitute an API model or
  lower reasoning effort to simulate speed. Verify native-codex-settings and
  native-agent-runtime regression tests.
  Publish live Codex reasoning activity only for the active thread and turn.
  Forward one content-free status per turn through existing progress events; keep
  reasoning fragments on the host and outside the first-response timing.
  Verify stale notification rejection and delivery through the Desktop host.
  Keep one idle Codex process for up to 30 minutes (NATIVE_IDLE_REUSE_MS), scoped to its authorized
  account, Space, Mico, conversation and exact runtime binding. Retain its process
  slot, clear it on host disable/account changes, and reject retired turn events.
  Verify native runtime, Desktop engine and process-slot regressions. Use the
  opt-in VERIFY_CODEX_REUSE live check for first activity and first text.
  Claude Code gets the same 30-minute idle reuse after a successful turn: its stream-json
  process, MCP bridge and private system prompt file stay with the exact account, Space,
  Mico, conversation, binding, workspace, settings, model choice and CLI/credential
  identity. The idle bridge refuses every call; each turn binds its own executor and
  clears earlier call ids. Failed, stopped or paused turns, a waiting slot, an update,
  sign-in/out or install, and host disable never keep it.
  Before a reused restricted Claude turn, check the managed MCP bridge and reconnect it
  in place when failed. Share one two-second deadline and cool down unsuccessful probes.
  Keep tool calls closed during preflight, recheck turn authorization and never replay a
  prompt or tool from recovery. Leave user-loaded MCP configurations alone.
  Verify native-agent-runtime with failed, unresponsive and mismatched bridge fixtures.
  Only the stable part of the instructions binds a Claude Code or Codex session
  (sessionInstructions drops memory, open notes and the teammate list), so a routine
  that updates a note resumes the session with the new instructions instead of
  starting a new one and resending the history; an open process still restarts.
  The native OpenCode engine is opt-in per Mico and uses the server's installed
  CLI over ACP. Its picker lists `opencode models --verbose` from a throwaway private profile
  holding only the host's provider credentials and definitions (no plugins, MCPs or project
  config; tool-capable, non-deprecated models, at most 256, the CLI's own model first and
  marked default). A chosen `provider/model` goes in Bot.nativeConfig.modelId (no effort, Fast or
  user settings) and the run imports only that provider and binds a new session to it; without
  one OpenCode keeps its own model. Verify opencode-profile and chat-header-model tests. Preserve operator account/Space grants and a private CLI home per
  conversation. Keep project config and external plugins disabled and deny native
  permissions outside the approved MCP bridge. Keep the explicit MCP object
  schema root even for union schemas and expose the authorized file tools with
  descriptive bridge names so OpenCode can discover and call them.
  Some OpenCode versions leave ACP prompts pending after a provider quota error.
  Recognize only the primary model's quota diagnostic (openCodeQuotaDiagnostic)
  and fail with the fixed usage-limit message; never forward CLI stderr to chat.
  For Desktop OpenCode, resolve a
  project or task worktree on the native host from the existing local grant.
  Use it for the CLI and ACP working directory, keeping the private profile and
  session on the host outside the repo. Resume only with the same project binding
  and an ACP CLI that advertises session load. The chat picker discovers native
  engines from the Mico's authorized computer. An offline Desktop never offers
  the server's engines or delegates its run to them. Verify the scoped settings and
  native-agent-runtime tests. Protocol fixtures do not qualify real inference.
  Managed CLIs (specs/native-engines/spec.md phase 3) live in one store per host user,
  provider-runtimes/<engine>/<version> (Desktop's profile, a server's data folder). First installs
  use the exact npm URL, sha512 integrity and size bounds in packages/adapters/src/native-engines.lock.json
  (regenerate with scripts/native-engine-lock.mjs). Desktop updates follow the npm channel and
  target package in that lock with the same checks. Check the bundled and published blocklist
  before a managed executable starts. Existing turns keep their version and new turns wait while
  an update is being verified. The hosted native-engine canary tests each target without model
  requests. Its locked npm install is scoped to contracts and the workspace root.
  Downloads are verified before unpacking into staging, every file's SHA-256 is
  recorded and `--version` checked before the folder is used, and again before a session's first
  start. No administrator rights, global npm or CLI updater. Resolution: an absolute
  native-agents.json command, then the newer of the managed copy and PATH (the person's CLI wins
  ties; macOS/Linux add the login shell's PATH), then the managed copy. A PC installs through
  `engines.install` → the owned Desktop's `engineInstall` (`engineInstall: 1`) with the same
  This PC, owner and consent checks as `engines.account`; server hosts keep installOpenCode
  behind allowOpenCodeInstall and the account/Space grant, and the pre-store OpenCode 1.19.5
  copy is adopted by its pinned hash. Preserve operator command overrides and the no-fallback
  model policy. Verify native-engine-store, native-login-path, desktop-agent-engine,
  host-computer, the engines route tests and chat-header-model.
  EngineUpdateToasts (as the reference app's provider update notices; behavior only)
  shows the open This PC Mico's engines.forBot updates/installing as one persistent
  top-right sonner toast per CLI (id engine-update-<engine>): offer with versions and
  Update (engines.install with that version), live progress polled every 2 s, the
  failure with Retry, then "updated" closing after 6 s. Idle PCs are read every 10
  minutes; a closed offer or failure is not shown again in that window; server and
  Team computers are never asked. Verify engine-update-presentation and
  engine-update-toasts tests.
  Signing a PC's Codex or Claude Code in or out (specs/native-engines/spec.md phase 1)
  goes through `engines.account` → the owned Desktop's `engineAccount` method, only
  for a This PC Mico (never server, Team or isolated computers) and under the PC's
  account scope and local-access consent; the Desktop reports `engineAccount: 1`.
  `native-account.ts` runs the CLI's own login: Codex `account/login/start` in its
  app server (browser on that PC, or a device code for another device), Claude Code
  `auth login` in a visible terminal (never hidden, never typed by Mycellios).
  The CLI keeps its credentials and receives the provider's callback itself; only a
  device code leaves the PC, and sign-in page addresses are HTTPS-checked and never
  logged. One login per engine, closed after 10 minutes; sign-in and sign-out drop
  the cached probe and a pending sign-in rereads status every 2 s. Sign out asks for
  confirmation. Verify native-account, native-signin, desktop-agent-engine, the
  engines route tests and chat-header-model.
  Gemini CLI, Cursor and Kimi Code are engines `gemini | cursor | kimi` (ACP_AGENT_ENGINES,
  specs/native-engines/spec.md phase 5a) over the shared ACP client; `acp` stays the
  operator's absolute command. Each CLI's quirks live in one ACP_AGENT_FLAVORS entry
  (native-acp-agents.ts: launch arguments, PATH names, the Windows npm `bin` script run
  with Node, sign-in step, ACP Registry id). A signed-out CLI's first turn names its own
  sign-in step, a CLI without HTTP MCP is refused and one turn runs at a time. Servers keep
  only engine ids they know from a PC. Phase 5b, each behind a capability older Desktops omit:
  the PC reads the ACP Registry itself (native-acp-registry.ts) and installs into the store
  only a verifiable distribution (exact npm version with integrity and no `dependencies`, run
  with Desktop's Node, or a .tar.gz/.zip/bare program with the entry's SHA-256), checked like a
  managed CLI; zip entries are refused on encryption, zip64, links, traversal, duplicates,
  count/size and a 100:1 ratio, and never inflate past their declared size. NativeEngineUpdates
  offers the registry's newer verifiable version (forBot.registryUpdates, EngineUpdateToasts)
  with the managed-update holds and clean-up. Other entries stay `blocked` with their reason,
  never installed. Desktop reads
  each installed CLI's methods, sign-in and models with `initialize` plus a prompt-free
  `session/new` (native-acp-probe.ts, 10 s, cached a minute); sign-in runs ACP `authenticate`
  or the CLI's terminal method in a visible terminal, never `env_var` methods and no sign-out.
  A listed model is saved in Bot.nativeConfig.modelId (model only) and set with
  `session/set_model` on each new session; a model no longer listed fails the turn, a CLI
  listing none keeps its own. Verify native-acp-agents, native-acp-registry,
  native-agent-runtime, native-engine-store, the engines route tests and chat-header-model.
  `engines.codexQuota({ botId })` reads a This PC Mico's own PC through the
  `engineUsage` host method (never inside `environment`, so runs are not slowed):
  only a Codex whose CLI confirmed a sign-in, `account/rateLimits/read` mapped by
  `nativeCodexQuota`, cached a minute on the PC (`native-usage.ts`), checked again
  against AccountPlanLimitSchema on the server. Without a Mico it keeps the
  server's own Codex under the operator grant. The rail passes the open Mico.

- Space export follows specs/agent-space-export/spec.md (the reference app's workspace export
  is a behavior reference only). `spaces.export` is for the owner only: the route guard
  refuses non-owners of the request's Space and `exportSpaceForOwner` requires the `owner` role
  on the target. It reads the owner's own rows as that Space's tenant through the encrypting
  client (never raw ciphertext), maps an explicit column allowlist into the versioned
  `SpaceArchiveSchema` (contracts) and never reads connections, OAuth, MCP/channel/webhook/
  script secrets, push subscriptions, computers, native CLI settings, members' threads or
  uploads. Credential-shaped text becomes `[redacted credential]`. SPACE_ARCHIVE_LIMITS bound
  rows, messages, text, embedded attachment bytes and time; anything left out is counted in
  `omitted` and `complete` turns false. One `space.exported` security event carries counts
  only. Another server imports one Mico at a time through the agent import's document path
  (`spaceArchiveMicoDocument`); there is no server-to-server credential flow. Ownership
  transfer is specified, not built. Verify space-export (API), space-archive (core and
  contracts) tests; a large real export and an encrypted PostgreSQL run are NOT RUN.

- Ask aside lives in a resizable side pane, with transient state pinned to user,
  Space, Mico and task. Hiding or switching panes preserves pending exchanges;
  closing deletes them and aborts only the aside request. Move a plain text draft
  there only when it has no files. Never send, steer or stop the main task from
  the aside pane. Respect the current contextStartSeq and send-key preference.
  Side-question generations are ephemeral: meter usage, but do not write a chat
  message or a Pi session transcript. Clients send up to 20 recent exchanges when
  the capability probe advertises extended history, and up to eight otherwise.
  The server retains its context budget and model output token cap. Verify scoped
  pane/composer/API tests.

- Pinned messages are personal per account/Space/exact thread, or pinned for that
  person by their own Mico with pin_message in its own main chat or side conversation
  (`pinnedByBotId`, shown as "Pinned by {Mico}"; never in groups or outside chats).
  Mico pins count toward the same 100 per conversation under the same lock; the person
  can unpin them or adopt them by pinning, and a Mico never unpins the person's pin.
  Store references, not copied message text; preserve encrypted reads and transcript
  visibility. Resolve the thread and message before writes. Header pins use existing
  jump paging; message menus and touch actions share MessagePinsContext. The pins
  popover (phone too) also lists all of a Mico's conversations (pins.mico, newest 200,
  each with its conversation); opening another one restores it if archived, then jumps,
  and says so when the message is gone. Unpin never deletes history or starts inference.
  Check message-pins API/UI tests and `node --import tsx scripts/verify-message-pins-db.ts`
  for the real migrations, isolation, Mico pins, the combined list, FK cleanup and
  concurrent limits; see specs/agent-message-pins/spec.md at the repository root.
  Never activate its migrations outside an authorized scope.

- Mico task conversations use MicoTaskTabs: one Mico keeps independent named
  conversations behind the compact + action and the Conversations picker.
  Keep sidebar rows and tabs on the same user, window Space and Mico key,
  including the unpinned personal window. Highlight only the visible active conversation
  or its Mico when the conversation is hidden. Verify with verify-mico-tasks-ui.mjs --sidebar-tabs-only.
  Mico page-browser tools use a tab keyed by the server-owned conversation on
  Docker computers. A display lock serializes tab activation and CDP input.
  Preserve the browser's existing cookies and desktop permissions. Scoped calls
  require a compatible supervisor and helper; never replay against a focused
  tab on an older image. For a waiting takeover card, Open focuses the saved Docker
  tab for its exact waiting run and takes control under the existing lease. Never
  silently open another tab when that target is gone. Update the API, supervisor
  and computer image together. Verify the supervisor, helper, and browser handoff tests.
  On isolated Boat computers, private owner routines can observe and act on a
  separate display per Mico. Reset its temporary profile on each new lease, keep it outside backups,
  release it even on cancellation and never offer interactive takeover.
  Boat startup has a six-minute inactivity limit and a thirty-minute total limit.
  Count completed setup steps, downloaded home bytes and verified restore batches.
  Lease renewals do not count. Keep rollback independent of the cancelled signal,
  preserve the previous owner and reject late activation. Restore all portable
  files in bounded, verified batches outside the checkpoint directory. Preserve
  literal Linux names across Boat checkpoints and restores. Inline write receipts
  can match the exact requested path or its exact suffix after `/home/user/`.
  Signed transfers require the exact requested path. Only "/" separates
  path segments. Skip non-UTF-8 entries during directory walks, including link
  targets, with one path-free warning per walk. Preserve the original entries
  and literal U+FFFD names. Reject corrupt archive paths and malformed Boat
  listings. Log only phases and totals. Check boat-sandbox, computer-lifecycle,
  home and home-archive tests.
  On the shared personal Boat deployment, BOAT_BUDGET_POLICY=box_20 checks live
  limits before each start, resume, recovery and replacement. Leave it unset on
  other accounts. Only the hosted Agent build selects the `hosted-boat` Docker
  stage. Keep `self-host` last and inherit it directly from `runtime` so default
  builds omit the variable. Keep the external stop guard and Centinela PRE leases separate.
  Verify boat-sandbox, sandbox-provider-env, host-aware-sandbox and computer-idle.
  A routine can opt into a headless browser only in its own conversation on a managed
  isolated Docker computer. Fresh routine runs that would use This PC or a shared
  computer pin a private server workspace under the run lease and use a server Pi
  model. The Mico keeps its computer assignment. Resumes keep the recorded workspace.
  Verify offline-cloud-workspace tests for assignment, ownership, and forbidden fallbacks.
  The run fence keys a separate Chromium user-data directory.
  Close it before releasing the lease and retain the helper lifetime cap after disconnects.
  Keep saved login, upload, desktop focus and download actions outside that browser.
  Qualify the supervisor fence and prove cookie/storage separation and cleanup in Chromium.
  The handoff then shows only that tab: the page-browser helper's `tab-stream` screencasts
  it over CDP through the control gateway (`tab.html`, sealed like the embed page),
  follows popups it opens and replays only validated input. It belongs to the control
  lease and stops with it; Show desktop returns to noVNC. Older images fall back.
  The phone menu groups conversations by unread, read and archived state, counts
  open conversations waiting for the person, and gives owned rows a touch menu
  with the same actions and a delete confirmation. Verify the mobile fixture in
  `scripts/verify-mico-tasks-ui.mjs --mobile-menu-only`.
  On desktop keep the main chat fixed and scroll the open conversations
  horizontally, revealing the active tab. Keep New conversation first in the
  + menu with conversation history. Verify with the same script using
  --navigation-only. Never close or delete history to make tabs fit.
  development.list returns each thread's server-derived kind plus its lifecycle from
  the thread itself (archivedAt, deleteAfter, a run-derived state running/queued/
  waiting/idle/closed, outcome, lastError, titleSource, startedBy, updatedAt, unread):
  the picker lists open threads by updatedAt with a ThreadStatusMark (working dots,
  queued clock, needs-you question, failed X, unread dot) and a relative time, marks
  routine, workflow and delegated threads with a short label, lists archived
  conversations last in a folded Archived section (choosing one restores it and
  opens its tab; desktop rows keep their actions in the context menu, with no Main
  chat row since the Mico name is the main chat),
  hides deleting ones, and offers rename, archive and delete only for the person's
  conversations and the ones their Mico started. A task tab marks its own thread read once that
  task's snapshot has loaded (never on hover) and never clears the main chat's dot.
  search_history/read_history (core history-access, adapters history-tools) read the
  run's own thread. From the Mico's main chat or an ordinary side conversation they also
  list its conversations without a query (main chat and side conversations, archived
  too, never deleting ones; kind, state, outcome, request/reply previews, cursor),
  search this conversation first, then the main chat and the 8 newest side ones (each
  match tagged with taskId; 5 results, at most 10) and read any of them by taskId.
  Routine threads read only tasks the Mico opened; delegated/project threads, groups,
  outside chats, routines, webhooks and background work stay on their own thread. Same
  owner/Space/unarchived-Mico fence and per-thread New chat boundary; results stay
  untrusted. Sidebar search also returns side-conversation messages (opening ?task=)
  with kind filters, and each chat has an in-chat search (threads.searchMessages); both
  keep blind-index token matching for encrypted messages.
  The sidebar’s Create menu contains only New chat, New Mico and New group.
  Keep search and the roster outside it. Create Mico and chat folders from the Micos menu.
  Show chat folders under Micos. Account settings open from the Settings button;
  the desktop rail has no profile menu. Ctrl/Cmd+N opens the same
  direct model conversation when the host delivers the shortcut. Store its title and history
  as encrypted DirectChat content scoped to the owner and Space. A project groups the
  conversation. Send only this chat's messages via a personal connection or the
  owner's verified Mycellios connection. Prefer a free model for new drafts.
  Paid models require an explicit selection.
  Keep the managed catalog and wallet authoritative. Never attach a Mico, its
  memory, tools or an implicit paid fallback.
  Require a live quote and keep the payer on retries. Test direct-chat and
  content-encryption on an isolated PostgreSQL database.
  Starting a topic from a Mico’s menu opens a draft
  tab (`?draft=1`, no thread): its composer keeps unsent text per Mico under
  `bot:<id>:new-conversation`, and its first message creates the conversation with the
  draft's stored request key (shared by Dashboard and chat) and sends through a new immutable
  client bound to that thread, which reads it first; the main chat's client never
  carries it. A refused first send removes the empty conversation; an unconfirmed one
  moves the submitted text, selections and files to the new conversation's composer
  without replacing later edits in the draft tab. The draft tab becomes that
  conversation in place. Nothing is created for a draft that is never sent. The
  draft hides main-chat parts (transcript, Reset context, queue, reply, voice, pins)
  and never marks the main chat read. The first committed user message
  supplies the title in the same transaction, without a model request: its first
  non-empty line (else the first file name), at most 120 characters ending in "…",
  titleSource auto; later messages preserve it. Manual rename is owner/Space/Mico-
  scoped, accepts 1-120 characters on one line without control characters (the
  server explains a refusal) and sets titleSource user, which no automatic title
  replaces. Rename stays available by clicking the selected title, double click, F2,
  from a tab's context menu or the picker. Tabs (lib/thread-tabs.ts, one store per
  user/Space/Mico shared by every strip and window) keep order, the active tab and
  parked places, capped at 50 stored ids (never a limit on conversations). A tab's
  menu offers Open, Close tab, Close other tabs, Close tabs to the right, then Rename,
  Archive and Delete for own conversations; the Mico name (main tab) offers the close
  actions only. Delete/Backspace and a middle click close a focused tab, Alt+Shift+
  Left/Right and dragging reorder, Alt+Shift+Down/Up step through tabs (not inside a
  text field holding text; the roster ignores Shift for its Alt+arrow reorder).
  Archive goes through the server's stop-then-archive and closes the tab. Delete hides
  the tab at once and shows "{title} deleted" with Undo for the server's window, which
  restores it at its place; it is disabled while the conversation works and a phone
  asks first without Undo. A tab whose conversation is archived or deleted elsewhere
  closes (its open view leaves for the tab on the left) and returns on restore. A
  conversation the Mico started (startedBy agent) joins the end of the tabs in the
  background without navigating, shows "{Mico} opened this conversation" and can be
  renamed and deleted like the person's own. In narrow headers the conversation strip
  scrolls while the + menu remains available. Side threads use the placeholder
  "Message {Mico} in this conversation", show the thread's lastError card until the
  next turn and load older messages by themselves near the top. A "thread" mention
  (same owner, Space and Mico only) stores a thread_link block shown as "Open
  conversation {name}". Verify MicoTaskTabs, thread-tabs, new-conversation, composer,
  transcript-autoload and thread-target tests.
  Edit inline: Enter/blur saves and Escape cancels; retain failed edits for retry.
  Lifecycle (thread-lifecycle in core/db, side-threads.ts in the API): archive from
  a tab, Tasks or the phone stops first (queued messages, runs, delegated work; a
  request parked only on await_event waits stays parked), retries for up to 15 s under the thread lock sends take, then archives or explains
  that the conversation still works; restore undoes a pending delete before it
  reopens an archive. Delete (conversations the person started, not app threads)
  is refused while any run or delegated work is unfinished, hides the thread with
  deleteAfter = now + 6 s (undo = restore), refuses writes meanwhile, and the
  thread.delete job or the reconciler removes it 5 s after: Mico outputs made only
  there, Pi/native session files, then the thread row, whose cascade takes messages,
  steering, runs, pins, Tasks entry and task notes. The same purge removes that
  owner's revisions sourced from the conversation. If a shared note needs
  restoring, save its latest independently sourced content as a new revision
  through encrypted Prisma, or remove the note if nothing remains.
  Uploads and outputs shown in other
  conversations stay. The main chat is never archived or deleted (also a DB CHECK).
  No open-conversation limit and nothing is archived automatically. finalizeRun,
  stopThreadRuns and expireStuckRun record outcome/lastError (2000 characters, never
  from background runs); the person's next message clears them.
  Before task navigation, including from the Projects sidebar, prime the
  destination's account/Space-scoped shell metadata and only its own cached
  transcript. Key the Projects list by the resolved Space so selecting a task in
  the implicit primary Space keeps the same list on screen. Keep immutable
  RPC/draft isolation, tab titles and open-tab state across the scoped remount
  without a whole-page loading frame.
  A seeded tab switch reads the destination's history directly without duplicating it
  through bootstrap. Cold web history and bootstrap request the recent window.
  The direct history read for a selected side conversation returns a normal
  bounded page so short conversations arrive in one response. It checks account,
  Space and Mico ownership while selecting only fields needed for the snapshot.
  Inactive threads read 24 stored messages first and can page back normally.
  Active runs and explicit history reads keep their current window. Preserve the
  snapshot cursor and avoid evicting already loaded history on this first read.
  While the first read is pending, show loading in the chat pane. Prioritize
  history over the explicit list of secondary control reads, with a bounded hold
  across rapid navigation. Resume queued control reads at most two at once.
  Start a cold same-Space history read at roster selection and consume its fresh,
  scoped result in the incoming shell. Keep writes, auth recovery and realtime
  direct. Reuse fresh model and account queries within their existing scope.
  Roster rows warm that same read on press, focus or a 120 ms hover, and once the
  open chat has history the first four visible Micos of the current Space warm
  one at a time while the window is visible (not on phones). Never cross a Space
  boundary or mark them read. Verify roster-history-preload tests.
  A Mico switch reuses account-wide reads: the header model picker keeps me,
  connections and catalog for HEADER_MODEL_REUSE_MS and rereads connections and
  catalog older than 30 s when it opens; the rail quota rereads only the Mico's PC Codex reading and keeps plan
  limits for a minute (its timer, popover and Refresh still read them). Verify
  chat-header-model and ProviderQuota tests.
  Projects warm up to twelve conversations across folders with two concurrent
  background reads per account and Space. On the default route this starts when
  authenticated bootstrap retrieves the Projects list, while the shell mounts.
  The remembered conversation leads the initial queue. The sidebar takes over
  the same queue without restarting in-flight reads, prioritizing the intended
  folder's first two slots before giving the other folders a turn. Store only
  the conversation ID.
  Pointer and keyboard intent can warm another row. Reuse the same memory-only
  snapshot and never mark a conversation read until it is opened. Verify the
  preload limit and folder changes with SidebarProjects.test.tsx.
  Preload at most two tab/picker destinations independently in the scoped memory
  cache, including when only the active tab fits on mobile; pointer/focus intent
  may warm another destination. Pending asks are preloaded without marking them read. Roster replies target the owned task thread and scroll to its loaded card.
  When the main chat shows requests from other conversations, warm the first two
  distinct destination histories through that same cache. Start a cold tab read
  at selection and share it with the destination shell. Remember the last visited
  open tab (`lastOpened`) in the account/Space/Mico-scoped tab metadata and warm it
  first, before the conversation list responds; opening a Mico's main chat and
  Desktop's initial bootstrap (once account and Space are confirmed) warm that one
  conversation too. Store only ids; every preload is a regular authorized read.
  On a tab switch the transcript mounts the recent rows first and the rest of the
  loaded history on the next frames; jumps and unread boundaries keep the complete
  projection. Desktop's `conversationHistory` bridge keeps up to three settled
  plain-text messages per opened default-Space side conversation, sealed with the
  OS secret store, bound to the session cookie (read in main only) and exact scope,
  24 conversations and seven days at most, deleted on sign-out. Shown only while
  that conversation's history read is pending, without actions or navigation
  delay. Verify conversation-history-store, preload, sign-out, MicoTaskTabs,
  PendingAnswer, bootstrap and transcript-new-messages tests.
  Read messages, active runs, and the event cursor in one Repeatable Read snapshot
  without taking a thread row lock. Verify the navigation and lock regressions in
  conversation-tab-history.spec.ts and working-bot.postgres.test.ts.
  Verify MicoTaskTabs, query cache isolation, auto-read,
  development-conversations, side-threads, thread-deletion, core thread-lifecycle,
  DB messages and history-retrieval(.postgres) tests plus
  `node --import tsx scripts/verify-conversation-titles-db.ts` for atomicity/isolation,
  `node --import tsx scripts/verify-thread-lifecycle-db.ts` (migration backfill, archive,
  delete/undo/purge, lock races), verify-task-conversations(-route)-db.ts and
  `node scripts/verify-mico-tasks-ui.mjs`.
  The wide header starts with the fixed Home tab for the main chat,
  followed by the conversation tabs and a single + menu. On the right only the model, pins and
  Chat tools; Tasks lives in the rail and chat search opens with Ctrl/Cmd+F. The picker marks open
  tabs independently of routine and unread status. Closing a tab keeps its
  history. Keep Create Mico separate from these actions.
  Reset context is a confirmed secondary action for the main chat only; never
  expose that endpoint from an independent task or label it New conversation.
  Verify the task navigation and NewChatControl regression tests.

- In the expanded desktop sidebar, show pinned chats once at the top of Micos
  with a visible name and pin control. Preserve filtering and compact rows.
  Keep the main chat and new-topic actions alongside the
  expanded Mico's conversations. Project threads stay under their project.
  Keep folder membership intact when pinning and unpinning. Check
  space-sidebar.test.ts and SidebarMicoConversations.test.tsx.
- Keep a single desktop sidebar. Conversation status search opens on demand,
  and development tools open on the right from the active Mico chat.
  Status search reads development.list with two concurrent reads, scoped by account, Space,
  Mico and roster revision. Keep project rows out of the regular tab cache and
  skip pending deletions. Verify ade-sidebar.test.tsx and ade-sidebar.spec.ts.
  ADE tools use the native project conversation grant and owner revalidation for
  each IPC request. Keep file paths worktree-relative, commits review-bound and
  the interactive shell inside Linux bubblewrap with util-linux script, without
  network or host home access. Reattach only through the validated native task.
  Stop on host disable, failed ownership checks or 15 minutes without input.
  Repository selection and worktree admission use local Desktop IPC only.
  GitHub comparisons require the cached origin ref to match HEAD. Never push
  automatically. Reserve 320px each for chat, tools and browser or switch tabs.
  Reject Git links, nested repositories and filters applied to paths in the base,
  index or worktree. Allow unused global filters. List untracked symlinks without
  following or staging them. Read new text previews only on selection. Bind the 1 MiB
  preview to the full diff, require explicit additions and a clean index, and
  recheck access before committing. Linux shells also require util-linux prlimit.
  Set MYCELLIOS_TEST_ADE_BWRAP=1 for the isolated ade-terminal tests on Linux.
  Check ade-tools, ade-worktree, project-conversations-ipc and project-workspaces.
- Desktop Split view in Shell keeps up to two visible conversations and a tab for each additional
  selection. Bind each right-hand chat to its own Space and optional task with createSpaceRpc.
  Never send through the coordinator client. Keep direct chats on DirectChat and preserve draft keys.
  Only visible panes poll and mark read. Check parallel-chats, SideConversationView, sidebar-roster,
  sidebar-header, SidebarProjects, direct-chat and conversation-pane tests.
- Side conversations stay visible from the main chat and the sidebar
  (specs/conversation-surfaces/spec.md; the reference product is a behavior reference only).
  The side panel's Conversations pane (from Chat tools) lists the open conversations and the
  draft by activity with ThreadStatusMark and time, "Waiting for you: N" (state waiting), and
  opens one in the chat or beside it as a pane tab (Open in the chat, Close; closing shows the
  right, then left neighbour, else the list; phones have no beside view). A beside view and a
  pending answer each use an immutable client bound to that thread. The right panel
  reads the exact conversation before sending a reply through threads.answer.
  Credentials and takeovers open their conversation. Keep other threads' requests
  out of the main transcript.
  The roster carries unreadCount (main-chat replies after the read cursor and the person's last
  message, no progress notes, capped at 100, shown 99+) and a conversations summary (open,
  unread, waiting, working, revision) from one metadata query per list; a failed read keeps the
  roster. Rows show the number, else a numberless badge for replies only in conversations, and
  rosterRowSignal order: answer, takeover, conversation waiting, error, working, unread, then
  conversation unread. Only "Needs you" adds a second line on desktop; an error is a small neutral
  triangle with its label for assistive technology, never red text. A desktop Mico row expands (stored per device) to the conversations
  needing a look plus 3 recent (Show N more/Show less), read again when revision moves. Mico Mark
  as Read uses threads.markAllRead({botId}) (main chat and open conversations, never archived or
  deleting); Mark as Unread makes the newest reply unread; the view menu's Mark all as read calls
  markAllRead per Space. "Needs you" sits above the roster only while something waits and leaves
  rows in their folders. Keep the pending count independent of unread messages.
  Grouped errors expand to the affected Micos and their original chats. Only the
  explicit hide action dismisses their sidebar alerts. Its rows show the roster's waitingSince and, for an ordinary question
  only (currentMicoScriptQuestion), waitingQuestion; other cards keep their text in the chat.
  Stuck-work reconciliation reminds an ordinary question once and never cancels it, so a late
  answer continues the run; approvals, secrets, other cards, takeovers and queued runs still
  expire after 24 h. The device filter (Micos, groups, unread, working, folders) and Recent
  activity sort are opt-in: never change the default order or grouping. The transcript shows
  "N new messages" with Jump and Mark as read while the New divider is out of sight. Verify
  ConversationsPane, SideConversationView, PendingAnswer, SidebarMicoConversations,
  BotContextMenu, transcript-new-messages, sidebar-filter, conversation-pane, needs-you,
  sidebar-conversations, roster-status, sidebar-chat-order, thread-read(-routes) and db
  conversation-surfaces tests, `node --import tsx scripts/verify-conversation-surfaces-db.ts`
  and `node scripts/verify-mico-tasks-ui.mjs`.

- A Mico opens its own side conversations with start_task/message_task/close_task
  (specs/mico-side-tasks/spec.md; the reference product is a behavior reference only).
  Offer and accept them only in its own main chat and owned routine threads, refuse them
  elsewhere with an explanation, and refuse await_event in agent-started threads. At most 8
  unfinished agent-started conversations per Mico, counted under a per-Mico advisory lock:
  no queueing, no automatic archive. One waiting only on an ordinary question
  (currentMicoScriptQuestion) holds no slot, since that question never expires; at most 32
  open in all, including those. The tool effect key names the thread, so retries replay.
  Turns run as agent_task through claimMicoRun (concurrency unchanged); message_task queues an
  agent_task steering row that is never claimed mid-turn. close_task stops through the
  work-stop outbox, archives within 15 s and sends no report. finalizeRun, stopThreadRuns and
  expireStuckRun write one folded task_report message in the main chat in the same
  transaction (nonce task-report:<thread>:<run>; no card for silent, person-started without
  a waiting teammate, delegation-parked or deleting turns). Report turns are ordinary paid
  turns: normal Credit admission and observers, tainted from the start. A bot_message turn
  that opened tasks replies to its teammate only once they settle (auto-outcome key; the
  reconciler retries). A report turn that an update or lost PC connection cut off
  (isInterruptedRunError) starts again from finalizeRun's own commit: a fresh task_report run
  on the same report message (nonce <report nonce>:recovery:<failed run>, so teammates keep
  waiting), INTERRUPTED_TURN_RECOVERY_DELAYS_MS and the recovery note; never a replay, and only
  the failure that ends recovery alerts. Tasks from a person's main-chat turn keep separate
  cards and queue one summary under the main thread lock after the originating turn and its
  tasks settle, including parked work. Standalone and teammate reports retain separate runs.
  Verify core/adapters agent-tasks, executor-agent-tasks, bot-messages,
  db events/messages, message-view and peer-exchange-groups tests and
  `node --import tsx scripts/verify-agent-tasks-db.ts`; fakes do not qualify a live model.

- Micos messaging each other and groups follow specs/mico-team-messaging/spec.md (the
  reference product is a behavior reference only). message_bot reaches 1-32 owned Micos,
  shares at most 10 workspace files as owner/Space artifacts, and takes reply_to_message_id
  and expects_reply; every recipient still gets its own bot_message turn, never a steer.
  Requests open bot_message_requests/recipients (ids and states only). Answers to a
  multi-recipient request are held and released as one turn under the request row lock,
  naming who did not answer; stopThreadRuns and the job reconciler settle stopped
  recipients, and a request nobody answered starts no turn. A bot_message turn that an update
  or lost PC connection cut off (isInterruptedRunError) starts again from finalizeRun's commit
  (queueBotMessageRecoveryInTransaction): a fresh run on the same message (nonce
  bot-message-recovery:<failed run>, INTERRUPTED_TURN_RECOVERY_DELAYS_MS, recovery note), which
  takes over the recipient row and the answers it read; the cut-off run returns no failure
  (botOutcomeReturnedAt), never a replay. Not for FYIs or turns that already answered, opened
  tasks or delegated work; only the failure that ends recovery reaches the teammate. "Waiting for replies"
  (tasks.awaitingReplies) reuses the person's Stop and the revisioned work controls
  (Continue = resume). Desktop keeps a bounded disclosure above the composer.
  Start it collapsed, and put actionable work
  before ordinary activity and completed replies. Narrow main chats use one bottom sheet for replies and queued
  messages, with a compact trigger. Use recipient states for the reply heading and
  use the server's settlement flag for dismissal. When delegated work leads the
  panel, show its state without the reply total. list_agents is read-only;
  interrupt_agent stops only turns working on the caller's own messages through
  the durable Stop and refuses the rest. Groups keep a
  purpose and a person-chosen leadBotId (additive `20261123090000` migration); routing is
  deterministic (mentions, @everyone, an opening name, else the lead) with no model routing
  call; a member's history hides other members' replies to the same message; "continue"
  resumes the stopped work of the newest request; send_to_group returns answers to the
  sender's main chat; history tools stay available and the 24-task limit is unchanged.
  A returned answer while the sender's other requests still wait (stillWorkingBotRequestRecipients, 24 h, only teammates actually working)
  is a partial return: it does not close the person's request or write a report, and the wake
  prompt (PARTIAL_RETURN_RULE) forbids calling work done before a teammate confirms it.
  Verify adapters/core bot-messages, group-mentions, message-visibility, thread-target,
  AwaitingReplies, CollaborationMarker, GroupPanel and SendToGroup tests and
  `node --import tsx scripts/verify-mico-requests-db.ts`.
  The isolated database check uses `inspectPrivateReel` only with a host-supplied test
  policy. It verifies the active lease, both private messages and bounded ZIP parts,
  and returns only a size and digest. Keep it out of the executor and tool catalog.
  Stores without `getBounded` cannot inspect a transfer. Never fall back to an
  unbounded read or settle the sender's request from this check.

- Group shared folders follow specs/group-shared-folders/spec.md (the reference product is a
  behavior reference only): up to 8 folders per group, chosen only with Desktop's native picker
  after the server confirms the owner/Space owns the group; the server keeps an opaque HMAC id
  (keyed by a private per-profile key, not the host token), a name and a label it assigns once
  (additive `20261124120000` migration, RLS), never a path. Grants stay in memory on the PC like
  ordinary folder grants, are pruned to the server's list and cleared for another account. Only
  a person-started turn (own message/call/reaction, or a same-thread handoff chain back to one)
  of a This PC (`dedicated`) member in the group's own thread carries them; never routines,
  webhooks, channels, Mico requests or background work. Re-read before each computer tool; the
  PC serves only ids it holds for that group, as `group/<label>/`. Never mount them on server or
  Team computers. Shared edit_file writes carry the read SHA-256 and are serialized per real,
  case-folded file. Shells keep OS permissions; ids gate file tools only. Verify adapters
  host-group-folders and group-folders, desktop group-folder-ipc, web GroupFolders tests and
  `node --import tsx scripts/verify-group-folders-db.ts`.

- "Branch in new conversation" (specs/conversation-branching/spec.md; behavior reference only)
  sits in the More menu of the last Mico message of each finished turn, main chat or side
  conversation, on desktop/web only (not phones, groups, projects or floating chats); disabled
  while a turn runs, which the server also refuses. development.branch is idempotent by
  requestId (taskKey mico-task:<bot>:branch:<id>, the existing unique key) and copies under the
  source's thread lock the visible messages of that turn's context up to its run's end (newest
  1,000) with new ids, a branch_origin system divider, files as new artifacts and storage
  objects (nonce branch-copy:<branch>:<source>, skipped by version lookups) and the compacted
  summary only when it ends inside the copy. Never runs, usage, costs, effects, events,
  reactions, pins, read marks or queued messages. Encrypted content is read and written again
  through the client (same Space key, new row binding); never copy ciphertext with raw SQL.
  Title "{title} #N" or the person's last message, startedBy branch, titleSource auto, read to
  the end; the tab opens right after its source and the divider links back, or says the source
  was deleted (branchedFrom* are SET NULL). The first turn gets BRANCH_HANDOFF_NOTE (files were
  not rolled back). No conversation limit. Deleting a branch removes its copies; deleting the
  source never touches a branch. Verify core/web conversation-branch, message-view,
  MicoTaskTabs and development-conversations tests,
  `node --import tsx scripts/verify-conversation-branch-db.ts` and verify-mico-tasks-ui.mjs.

- New chat is distinct from Clear: retain messages with a context_reset divider,
  advance Thread.contextStartSeq, invalidate local summaries/checkpoints and rotate
  the native session binding while keeping the same workspace and Mico settings.
  Reject busy/queued resets under the Send thread-row lock and deduplicate by
  client nonce. Model history, compaction and history tools respect the boundary;
  display paging keeps earlier messages. Verify scoped DB/UI/native tests and
  PostgreSQL transaction tests with synthetic temporary tables.

- Deleting a directly sent message from an idle private chat keeps a blank
  sequence slot and the original send nonce. It removes the visible message,
  its pin, saved quote links and source prompt, and invalidates summaries,
  checkpoints and native session reuse for that context. Queued messages use
  their own controls. Verify the isolated thread lifecycle and message action tests.

- Composer audio follows one clear split: Mic dictates an editable text draft;
  AudioLines opens the voice conversation, or closes its owner when active.
  The empty composer uses Voice, a draft uses Send, and an empty running turn
  uses Stop. A turn waiting for an answer retains Send. The + menu has one Voice entry and one supported-file picker.
  Preserve recording cancellation, Space/Mico ownership and explicit Send.

- Composio's connect dialog is sign-in first (`keyPage` on its built-in): "Sign in with Composio" opens the browser
  sign-in and can be cancelled (`connectMcpOauth` takes an AbortSignal); a personal `ck_` key sits in a quiet
  "Use an API key instead" fold, where the provider page opens in the system browser and `ak_` project keys are
  refused in the dialog. Integrations also lists every app Composio offers (`composio-apps.json`, loaded as its own
  chunk and refreshed with `node scripts/generate-composio-apps.mjs`; `COMPOSIO_APPS` is only the popular shortcut
  list): searching a popular app such as Gmail shows one focused hint and its sign-in dialog instead of the generic
  Composio tile or the full directory until Composio is connected; once connected, picking an app asks a Mico to
  connect it. The directory only names apps; never treat it as proof that an app is connected. Verify
  BuiltinConnectBody, PluginsOverlay, composio-apps and mcp-connect tests.
- `connect_app` is also the proactive offer: the Mico shows the card as soon as a
  conversation turns to an app it has no tool for. An app no managed provider lists
  (the shared Composio account is retired) goes through the person's own Composio:
  `connectApp` shows the Composio card (`composioConnectCard`, `forApp` names the app and
  its logo), or the ordinary `mcp_approval` card when their Composio exists but this Mico
  has no assignment, or only says Composio is ready. The web card (`ComposioConnectCard`)
  reuses the sign-in-first `BuiltinConnectBody`, then assigns only the verified
  server ID and revision to the Mico. Check that revision in the approval transaction
  before calling `onboarding.appConnected`. The server paints the card only when an enabled Composio server
  is usable by that Mico and queues one wake-up run (`queueMcpConnectedRun`) the first time.
  Mobile has no key step and points to the web or desktop app. Verify connect-app,
  app-connect, onboarding, ComposioConnectCard, message-cards and mobile app-connect tests.
- Marketplace integrations include a bundled remote MCP catalog when no managed
  provider is configured. Preserve managed-provider entries and deduplicate by
  app slug. Bind creation, OAuth and health checks to the edited Space; do not
  mark registration or cancelled authorization as connected, and do not approve
  a Mico's tool access implicitly from a catalog connection. Keep the X setup
  card mounted after unrelated search results so its pending state survives
  typing. At larger interface sizes, scroll only the section strip horizontally
  and keep the active or keyboard-focused section in view. Confirm managed
  disconnects against the displayed accounts and their current identities.
  On any account change, discard the decision. Cancelling an unfinished
  authorization stays direct. Verify PluginsOverlay and ui-appearance.

- Models on the person's PC (specs/local-models/spec.md) are the one exception to cloud-owned
  model requests. The provider `device` carries only a model id: no connection, key, endpoint
  or Credits. The server accepts it for a Mico (never routines or account roles), offers light
  mode (DEVICE_MODEL_TOOL_NAMES, plus only the two local studio tools on video turns
  with a capable Desktop) and never runs such a turn. DesktopAgentRuntime refuses every
  server route with DEVICE_MODEL_OFFLINE_ERROR, piFallback skips it, server Pi refuses it, and
  shared-member turns fail as unpayable. Desktop's DeviceModelRuntime maps the id to
  LocalModels' private loopback endpoint (pinned engines and GGUF files, size and SHA-256
  checked, per-start key, random loopback port, idle unload) and runs Pi with a small
  eager tool budget, Pi `light` mode (short style, no turn-style reminder, no work-plan loop)
  and no fallbacks; the executor's `lightRun` drops the long instruction sections and uses
  formatCurrentTimeNote. After studio approval, the device model only drafts scenes in
  a tool-free, ephemeral pass. The executor validates them, renders and confirms delivery
  only on the actual attachment receipt. Opening a chat warms the model. The standard
  llama-server b12613 engine reads a key file and restores the slot saved
  on unload and after turns (slot files live in the profile, deleted with the model). The default model is the fastest that meets the speed
  floor measured on that PC (after a warm-up request), never the largest that fits.
  Magnitude 0.3.41 offers fixed LFM2.5 Q8_0 choices (350M and 1.2B Instruct) and
  the opt-in `device` id `magnitude-auto`. Only Desktop resolves Auto at warm-up and
  on each turn. Prefer a usable installation, then the larger model meeting the
  20 tokens/s floor, or the faster alternative at 10 tokens/s or more. Check available
  RAM, dedicated VRAM and staging space. The latest local measurement replaces the
  estimate. Only a confirmed concrete download can install a model. Keep Auto out
  of llama.cpp recommendations and never change an explicitly selected id.
  Start only the pinned inference service with a private environment key and the selected
  GGUF. Verify its startup identity and single local model. Keep its served id in Desktop,
  outside saved choices, recommendations, llama.cpp slot operations and fallback routes.
  For direct, single-file Magnitude reads, constrain the initial Pi tool choice
  to the existing built-in read_file and the requested relative path. Keep host
  authorization, pause and completion handling. Never execute a call parsed from
  prose or report a summary without a successful read. The real turn check uses
  a temporary file with a random year and requires one matching read, the year
  in the reply and no tool use on the separate definition question.
  Direct Magnitude directory listings use only the admitted list_files tool
  for the requested relative folder. Render its immediate children directly
  and separately report empty, unavailable and partial listings. Keep names
  out of the model's answer pass. Verify magnitude-directory and the real
  Desktop listing checks in verify-local-model-turn.ts.
  A direct owner request such as `Crea notas/plan.md con el texto "Reunión"`
  binds write_file to that exact relative .md/.txt path and single line in a
  private chat. Preserve normal approvals. Require the Desktop createFile RPC
  and an exclusive open in the Mico workspace. Never fall back to writeFile.
  Verify magnitude-note, executor-readonly-approval, host-computer and real
  create/retry turns with both sizes and Auto.
  Direct edits such as `En notas/plan.md cambia "lunes" por "martes" y "10" por "12"`
  use one approved edit_file effect for up to five literal replacements in one
  note. Bind all pairs to the owner's message, match unique disjoint spans in
  the same original, and keep file contents out of the model response. Require
  Desktop replaceFile with the original SHA-256, serialized with other host
  writes. Read back and compare all bytes before confirming. Verify magnitude-edit,
  executor-readonly-approval, desktop-sandbox-write-containment, host-computer,
  host-group-folders and the real edit/refusal turns.
  Verify local-models, magnitude-service, magnitude-selection, device-model-runtime,
  local-models-panel, chat-header-model and preload tests. Run
  `apps/desktop/scripts/verify-local-models.ts` and `verify-local-model-turn.ts` on
  real hardware with the same profile directory and `magnitude-auto`.
  From `src/agent`, run `node apps/desktop/scripts/verify-magnitude-package.mjs
  <absolute-executable> <version>` on each target OS. It downloads the engine
  and 350M model in a disposable Desktop profile, checks automatic reload
  and runs Pi on those same files. Qualify signed-in chat separately.
  The self-hosted OpenAI-compatible trials `mycellios-magnitude-split-lfm2.5-1.2b`
  and `mycellios-magnitude-split-lfm2-8b-a1b` need operator-enabled private
  endpoints and the authenticated Engine loopback server. A trusted second
  computer sees activations and either token IDs (1.2B) or expert IDs (8B).
  Keep it outside the device catalog and automatic backups. Require an explicit
  Mico override and review the second computer in ChatHeaderModel before saving.
  Check chat-header-model including cancellation and a changed connection. Only direct private
  owner Pi text turns are supported, without tools or paid fallback. Check
  magnitude-split and run `node --import tsx scripts/verify-magnitude-split.ts`
  against the private split trial described in Engine's development guide.
  Use `--moe` for the 8B trial and `--extended` for six turns on either model.
- Private Micos (specs/private-mico/spec.md) keep every part of their content in Desktop's
  encrypted store (`apps/desktop/src/private-micos`): `node:sqlite` per account scope, rows
  sealed with AES-256-GCM under a `safeStorage`-wrapped key, deleted on sign-out or another
  account. Revoking computer access keeps them (closed, then reopened for the same signed-in
  account read from the window's session). Turns run in main through the existing Desktop
  agent engine (signed-in CLIs, the bundled local model or the person's own keychain key)
  with the local folder/notes tools, `shell` under the owner's command sandbox, and local
  stdio MCP servers the owner confirmed in a native dialog and enabled per Mico (credentials
  hidden from the page, redacted with the mcp-launch-secrets rules). Attachments come from
  Desktop's file dialog into the Mico's folder (chat types, 10 MiB); no byte crosses the
  bridge. Credits need per-Mico consent in Desktop's dialog; then only model calls go through
  `/api/desktop-relay/private-model` (desktop-private-model.ts): same native/session checks as
  the relay, hosted Credits observer hold and settlement, no retries, a repeated call id
  refused, no conversation/thread/run rows or content logs, per-account rate limit, 404 on
  older servers (Desktop keeps its refusal). Never add connectors, web, messaging,
  delegation, push or routines.
  The bridge answers only the owned main frame and never echoes input. Every web RPC refuses
  private ids (`assertNoPrivateMicoReference`, `pmcp_` included); keep them out of URLs.
  Moves to the cloud need Desktop's native confirmation first; moves from the cloud remove the
  cloud copy only after the private copy reads back. Verify the private-micos store/lanes/ipc,
  private-mico-tools, preload, private-micos lib, PrivateMico*, i18n-catalog, private-micos
  credits and apps/api desktop-private-model tests.
- Account-owned Desktop execution keeps the existing cloud account, conversations,
  model connections, leases and approval effects. Advertise agentExecution v1 only
  after the native host starts and authenticates remembered account consent.
  Desktop owns the Mico loop; cloud owns credential renewal, real model requests
  and producer-side credit accounting. Send only allowlisted model metadata and
  an owned inference stream to Desktop, never keys, OAuth material or endpoints.
  Keep approval judges on the server and preserve Team/task computer assignments.
  Native run receipts are account/server scoped and forbid replay after restarts.
  Approval/takeover continuations use a stable hash of the server-owned saved
  checkpoint as their execution segment. Fence and receipt each segment once,
  preserve the parent run/project identity, and refuse concurrent or repeated
  starts. Keep legacy initial-run receipts; reconnection alone grants no segment.
  Keep the native session open for outstanding callback replies after the engine
  ends. Report completion only after the complete stream and acknowledgements.
  The bridge carries plain data, bytes and callbacks only (no AbortSignal or class
  instance). The server owns the steering watch for Desktop tools: never send
  steeringPending across it. Verify with the Pi tool-call test in desktop-agent-runtime.
  A This PC turn never waits for the copy of the PC's workspace to the server: after finalizeRun
  the executor hands it to the `computer.checkpoint` job (one per computer, `computerCheckpointJob`;
  `checkpointDesktopComputerIfIdle`), which copies only while no run is executing on that PC,
  asks again 2 minutes later otherwise, and again when a run touched the PC during the copy.
  Turns queue it with `keepExisting` (a running copy is never detached) and their `runId`, which
  the Desktop requires for unscoped file work while the Mico has an isolated task. A failed copy only logs `computer.checkpoint_deferred`; if
  the job cannot be queued the executor copies itself, still after the reply. An error before the
  reply copies inline first, and server computers keep copying before the reply. The idle sleep
  never copies PCs, so keep this job as their only copy. Check executor-lazy-computer and the
  checkpointDesktopComputerIfIdle tests in computer-idle.
  Every bridge message costs a relay round trip, so keep them few and full: a model
  read merges consecutive deltas of one block and answers with everything buffered
  (desktop-model-batch.ts, bounded by bytes, never by a small event count); open()
  returns the first batch when the PC asks with firstBatch, and both sides keep
  working with peers that do not. Checkpoints go without awaiting the reply; the
  tool call follows on the same ordered stream. Worker callbacks marked with
  DesktopAgentRpc.notify (onCheckpoint, onToolCompleted) travel one-way, with no reply
  operation, when the PC understands `mode: "notify"`; a failed checkpoint still fails
  the run, and older peers keep their replies. A model stream that reached done is not
  cancelled (specs/desktop-agent-channel/spec.md). A PC that offers a oneWay `push` sink
  to open() gets every later batch sent to it, numbered from 1 and one at a time, and
  answers no reads; it orders and bounds them (pushedBatches), and older peers keep
  reading. A broken pushed stream is released and ends with `{ failed: true }`.
  Verify desktop-model-push too. An API that answers `agentChannel: 1` delivers a PC's
  agentMessage operations on its open agent channel (POST /api/desktop-relay/channel), never
  through a poll; the result POST still acknowledges them, a channel that ends returns the
  unacknowledged ones to the poll and the PC runs each operation id once. The channel is authenticated
  when it opens and every 60 s. An agentMessage of an agentRun still open on the same binding
  and session (admittedMessage) skips the per-message ownsBot query; revokeBot ends that run. The Desktop relay sends every
  complete line buffered during a result POST in the next one (RESULT_FRAME_BYTES)
  with the stream end joined to the last lines, and the API rechecks all of a PC's
  bound Micos with one ownedBots read. A turn asks its PC's environment as soon as the
  computer kind is known (groups after their shared folders), in parallel with the rest of
  its setup, and with `engines: false`: the PC then skips its CLI engine reads, which only
  nativeEngineState (the picker) needs. `run.prepared` logs `run.prepare_ms`, the setup time
  before the engine starts, and `run.prepare_stages` (ms since setup began at loaded, context,
  recall, model, computer, host and tools). Setup reads that do not depend on one another
  start together through `startedEarly` (a thunk, so a failure surfaces only where its result
  is awaited and a run that ends earlier ignores it); never start one before the checks it
  depends on. API and worker reuse a live MCP session's tool list for MCP_TOOL_LIST_TTL_MS
  (30 minutes; 0 asks every turn), as the reference app does. A new revision, credential
  record or expiring token waits for the server; otherwise the turn gets the list at once
  (up to twice the window) and the session check (secret digest) and a past-window
  tools/list run behind it, so a rotated credential or changed list reaches the next turn;
  a failed check drops the list. Tool calls still revalidate first. The worker likewise
  reuses Composio's tool list per user and connections (DEFAULT_COMPOSIO_TOOLS_REUSE_MS,
  refreshed behind later turns, same 2x bound); execute always rechecks accounts.
  `connector.tools_discovered` and `mcp.tools_discovered` log per-provider/server times.
  After a restart the worker discovers the tools of the (at most 30) Micos that ran in the
  last day, three at a time in the background (`warmToolSessions`, `worker.tools_warmed`),
  so the first scheduled turns find sessions open instead of connecting cold (14-20 s);
  a failure or shutdown leaves that Mico to its first turn.
  The worker's warm turn context (specs/warm-turn-context/spec.md) keeps history rows per
  Space, user and thread, and memory notes per Space and user, for 30 minutes, rereads the
  matching ids and each row's `xmin` every read and opens only new or changed rows
  (`run.warm_history`, `memory.warm_reused`); never serve a kept row without that check. Tools,
  instructions and the model key are built every turn (their reads overlap recall); only digests
  compare them with the previous turn (`run.warm_tools`, `run.warm_instructions`). Opened secrets are reused only for the same record and sealed value; fencing reads
  use uncachedSecretStore. Semantic and personal recall are bounded by
  MYCELLIOS_RECALL_DEADLINE_MS (`run.recall_late`); the model key resolves while recall runs.
  `agentWarm` goes only to PCs whose environment answer offered it and carries no run id.
  specs/turn-preparation/spec.md holds the measured plan. Verify host-computer tests. Verify desktop-model-batch, desktop-model-stream,
  desktop-agent-runtime and the Desktop/API relay tests.
  Phase 4 of specs/local-engine-default/spec.md gives only explicitly requested,
  recoverable owned Desktop shell commands the ephemeral loopback model token.
  Keep it out of the renderer, transcript and logs. The wallet transaction checks
  current billing ownership, opt-in and lease. It excludes shared Mico member turns,
  pins the approved turn ceiling and
  counts tagged unsettled and settled entries across segments and restarts.
  Verify desktop-tool-model, desktop-agent-runtime and model-credits.postgres
  tests. SDK and local child fixtures do not qualify an installed Desktop.
  Disconnects must not silently substitute a cloud run for an admitted local run.
  Before dispatch, a fresh turn can run in the cloud if Desktop is offline.
  Preserve local project and checkpoint bindings; a tool result payload alone
  does not indicate checkpoint recovery.
  Automatic server workspaces use separate home keys, preserve Team/dedicated
  isolation and pin the selected workspace to the run. Keep Bot.computerId and
  native project paths out of cloud provisioning.
  Keep callback/agent/command admission lanes bounded and native long polls
  authenticated again before delivery. The additive desktop_execution migration
  remembers the choice across API restarts; it does not move account data.
  Verify desktop-agent runtime/engine and relay tests, host consent/native runtime,
  and scripts/verify-desktop-execution-db.ts against isolated PostgreSQL. Physical
  installed-Desktop/mobile acceptance is separate from fixtures and builds.
- With Desktops online in one account/Space, an unbound Mico goes only to the PC
  its owner last chose (explicit Desktop bind, saved hashed in desktop_bot_devices
  so API/Desktop restarts and routines keep it), even when a different PC is the
  only one online. Without a saved choice: the one PC whose account registration
  reports its folder key (SHA-256 of the bot id, sent after the server's
  `ownership: 1`); without a folder report, a unique Team/This PC match
  (`chosenDevice.matchMode`: every online PC already holds owned Team/This PC
  assignments and exactly one holds this Mico's mode), else a sole online PC.
  Sessions of one PC count once. Anything else is `unresolved`, never guessed or
  offline. Relay placements are automatic; the first explicit bind there is still
  saved as the owner's choice, and explicit binds win. The saved choice is the
  Mico's home PC: after the server's `homes: 1` a bind from another PC answers
  `home: "elsewhere"` and moves nothing (no grant there, no task preparation);
  only `move: 1` (This PC, Move to this PC, Dev) or `computer.moveHome` changes
  it, refused while it works elsewhere or for an unregistered PC. A home that is
  offline while another PC is online fails with DESKTOP_HOME_OFFLINE_ERROR (kind
  `home`: "Choose its PC" opens the Mico's own PC choice) and never moves, even
  when its key looks gone; `computer.homeAlerts` lists the Micos of an offline home
  whose work waits for it (`waiting` runs; any PCs online or none) and "Needs you"
  shows one row per PC away past its `alertAfter` (the API's pcAwayNoticeAt, the same
  learned moment as the pc_away push; PC_AWAY_ALERT_MS, a day, when absent) or never
  reported, never per Mico, for idle Micos or for a night off (specs/pc-away-work/spec.md); its first
  Mico's PC choice can take the other Micos waiting for that PC along (one
  moveHome each). Desktop freezes its instance id in `desktop-instance-id` (bound to
  the profile path, same value as before) so moving the app keeps every device
  key; `desktop_devices` keeps PC names and last-seen times. Presence (pc-away-work
  phase 3): after the account response's `presence: 1`, Desktop's release says `quit` or
  `update`, and the OS suspend sends `sleep` without releasing (a PC that wakes within the
  lease carries on). The API writes `online`, `offline` with that reason (none from an older
  Desktop or a revocation) or `away` (a lease that expired unannounced; never from a relay
  that handed its PCs over) to desktop_devices state/stateReason/stateAt, queued per PC
  after its row, plus desktop_device_presence (owner RLS, newest 60 per PC, 30 days) only
  on a change. A PC that left while the API restarted stays `online` until it returns, so
  readers treat a stale lastSeenAt as away. `computer.devices` (homes.devices) reads that as
  each PC's state, reason and since, plus its homed Micos and waiting runs, for Settings →
  Computer's read-only "Your PCs" (PcDevices). Verify desktop-presence (db), the relay
  broker/API/client and PcDevices tests. Quit warning (phase 4): after `upcoming: 1` Desktop
  reads `POST /api/desktop-relay/upcoming` per Space every 5 minutes in the background (only
  run times, 48 h, at most 64: active, not separate-browser routines of the Desktop Micos homed
  on that PC; a failed read keeps the last lists), and an explicit quit with routines due
  within 12 h asks first (quit-routines.ts, after the active-work question, never for update
  restarts). Verify upcoming-routines (core), quit-routines and the relay API tests. Wake timers
  (Windows and macOS): the opt-in `wakeForRoutines` setting (null on Linux) lets RoutineWake keep
  one wake 2 minutes before the earliest of those times, synced every minute; a resume near it
  holds the app awake 10 minutes. Never in isolated profiles. Windows uses a Koffi waitable
  timer (windows-wake-timer.ts, resume flag). macOS (macos-wake-timer.ts) asks once for an
  administrator password when the setting is turned on, through osascript, to install the
  root-owned helper /Library/PrivilegedHelperTools/com.mycellios.wake and the visudo-checked
  rule /etc/sudoers.d/mycellios-wake. The rule lets only that uid run only the helper, and the
  helper accepts only `check` or `set`/`cancel` with one pmset date under the Mycellios owner.
  Never widen the rule to pmset or other commands. Keep one wake: cancel the previous one first,
  save the date in the profile and cancel it on quit or the next start. Turning the setting off
  offers to remove both files. After `wake: 1` the account registration carries `nextWakeAt`
  (null for none); the API writes desktop_devices.nextWakeAt only on a change, clears it on a
  quit release and the Devices panel shows only a future one. Verify routine-wake,
  macos-wake-timer, app-behavior and KeepAwake tests; a real wake needs physical
  qualification. The
  offline cloud workspace needs a really offline PC, and for native engines the
  server's nativeHostAccess grant (specs/desktop-mico-ownership/spec.md).
  Without that grant a fresh turn of a native-engine Mico answers on the server
  with its saved Pi model, else the account's main model (piFallback), captured
  as engine pi so resume stays there, and the chat note names the engine it
  replaced; with neither model it keeps the PC's offline message
  (specs/local-engine-default/spec.md). Admitted local runs never move. Verify
  relay broker/API/client, mico-folders, offline-cloud-workspace and runtime tests.
  Unattended work waits for its PC instead (pc-away.ts, specs/pc-away-work phase 1):
  a fresh routine, webhook, Mico-message, task-report or work-return turn of a This PC
  Mico whose home is away (or, without a home, with no PC online) goes back to the
  queue before any attempt with waitingForDevice (home key or `*`), waitingSince and
  wakeAt at the end of 7 days, which older workers also respect. It never fails,
  notifies or takes the offline cloud workspace. A routine's `whenPcAway: backup` (and the
  person's one-message backup below) with a native engine, when the server can serve the
  backup model (backupServed), runs as a Pi turn on the phase 2 server loop: checkPcAway
  records serverLoop and pcAwayBackup under the fence and writes one chat note
  (pcAwayBackupNotice, translated by system-notices.ts), and the executor keeps such a run
  on engine pi on every attempt, also when it continues on its PC. Phase 2: a Pi Mico whose model
  the server serves (never `device`) starts such a turn on the server instead, recorded
  as runs.serverLoop under the claim's fence (DesktopAgentRuntime keeps every serverLoop
  turn on its fallback, also after the PC returns); the PC stays its computer, unasked,
  and the instructions name it as away. The first offered computer call saves the Pi
  checkpoint and parks the run (pauseForAwayPc: a new 7-day wait, `pcAway: "paused"`
  terminating result, before any effect; a helper's call gets an error instead). When
  claimed, a paused run (pausedForPc) waits again while its PC is away and otherwise runs
  the saved call on the PC with pcStepWaitInstruction; routine times fold into it
  (foldIntoPcPause). A serverLoop turn its PC answered asks again before each computer call
  (createPcPresenceCheck, connected answers reused 30 s, no answer is never away) and pauses
  the same way when the PC has left again. Phase 5: the person's own turns (user, reaction, follow_up;
  isPersonPcTurn) of such a Pi Mico start on the server the same way while its home is
  away (another PC online included; with no home, several online PCs still ask for its
  PC), instead of the offline cloud workspace or DESKTOP_HOME_OFFLINE_ERROR. The person's
  turns of a native engine or a model on the PC wait like routines instead (parked before any
  attempt, announcePcWait), unless that message was sent with "Answer with {model} this time"
  (threads.send `pcAway: "backup"`, runs.pcAwayBackup, never for a Space member's turn): it
  then answers like a routine's `backup`, and when the server cannot serve it, it waits.
  Choosing it while a person's turn waits unstarted marks that turn and wakes it, the new
  message included (never for a queued delivery). PcAwayNotice above the composer of a This
  PC Mico on a CLI or a PC model says "MAC is away. {Mico} will answer when it is back."
  while its home is offline (computer.homes every 30 s; without a home, while none of the
  owner's PCs is online) and offers that one-message switch only with a backup (its saved
  model, else the account's main model, never a PC model); a send or a change of chat
  clears it. Parking a person's turn and a pause append `run.checkpointed` {reason pc_away,
  pcName, waitingSince}, the snapshot's runs carry `waitingForPc` {name, since} for queued
  waiting runs (one desktop_devices read, a failed read keeps no name), and the chat shows
  "Waiting for MAC; continues when it is back" with the composer's Stop; run.started clears
  it. A waiting person's turn holds new messages, reactions and group sends like any
  active turn (they steer it); waiting unattended work still never does. Test/Run and
  separate-browser routines never wait. Later times fold into the
  parked run (missedReason pc_away) and its note asks the Mico to open with what was
  missed. A PC's new relay session (released 90 s later), a move and the reconciler's
  5-minute presence check release it, and the run asks for its PC again when claimed.
  After 7 days the reconciler skips it with PC_AWAY_EXPIRED_MESSAGE and no push;
  pausing or deleting the routine cancels it. Waiting runs are not "working" in the
  roster, sends or the Conversations pane; the roster carries `waitingForPc` {count,
  deviceName} (one grouped read, a failed read keeps the roster) and the row shows a
  clock with "Waiting for MAC · 3" after work and conversation states, never pushed.
  The only push is `pc_away` (pc-away-notices.ts, the worker's reconciler pass, "If I'm
  needed"): one per PC and absence, once a PC with waiting work was last seen longer ago than
  its usual absence plus 2 h (phase 3: the 80th percentile of at least 7 returns in
  desktop_device_presence, at most 6 days; leaving for an `update` never counts and gets an
  hour's grace), else a day ago (or, for a key that never registered, its oldest work waited
  a day), never for `*`.
  pc_away_notices (system-only RLS) claims it under a hashed id of user, Space, key and
  lastSeenAt, which is also the requestId and Web Push event key; it opens the conversation
  of the work that waited longest and travels as `failure` with detail `pc_away`. A
  recipient-less pass claims nothing, unreachable channels release the claim, and an
  undelivered notice (paused, off) still counts. It closes (resolvedAt, then the provider's
  dismiss to native and web devices that accepted it) once the PC is seen again or nothing
  waits; closed rows stay 30 days.
  The routine editor offers `whenPcAway` only
  for This PC Micos without a separate browser, and it governs only the routine's own
  scheduled and signed-event runs: `run_once` (the default, also for null), `skip` (the
  claimed run goes back to the queue and expireStuckRun cancels it with
  PC_AWAY_SKIPPED_MESSAGE, no chat line and no push) or `backup` (native engines; without
  a backup model it waits). Routine history marks `waitingForPc` and `skippedPcAway`.
  Once ROUTINE_PC_WAITING_EVENT_LIMIT (50) runs of a routine wait, claimRoutineEvent
  records further signed events as ignored `pc_away` (test events excepted).
  `whenLimitReached` (routine-limit.ts; `wait`, the default also for null, or `skip`)
  governs the same runs when their own model hits a usage limit with a reset within 7 days,
  before any reply, effect, checkpoint or helper: the run goes back to the queue under its
  lease fence with limitResetAt and wakeAt one minute after the reset; `wait` starts it again
  once as a fresh turn (Desktop on the nativeSignInBackup segment, no backup model there;
  Automatic mode tries its eligible backups first, see AI models above),
  folding later times into it (missedReason usage_limit); `skip` cancels it with
  USAGE_LIMIT_SKIPPED_MESSAGE, no chat line or push. Test/Run fail as before. History marks
  `waitingForLimitUntil` and `skippedUsageLimit`; pause/delete cancels the wait. Stuck work
  counts queued runs from their wakeAt. Verify routine-limit, pc-away, pc-away-notices,
  executor-lazy-computer, desktop-agent-runtime, approval-effect,
  routine-lateness, routine-coalescing, stuck-work,
  expire-stuck-run, routine-events (db), routine-runs, RoutineRunHistory, desktop-relay,
  repos (db), roster-status, needs-you, web-push(.postgres), push-worker,
  NotificationPolicyTest, thread-target (API), thread-events, RunActivityStatus and PcAwayNotice tests.
  A native sign-in refusal before a fresh turn produces work can use a configured,
  compatible backup on the same execution route. Claude Code with a configured
  backup checks the resolved CLI for explicit sign-out before a fresh turn and
  reads structured assistant-frame errors. Resolve the backup through the
  owner's model connections and record the switch under the current run lease.
  On Desktop, use a separate segment for the backup so the original native
  operation cannot be replayed.
  For a confirmed Claude Code usage limit on a private user turn or incoming Mico
  message, offer a compatible configured backup only before any output or tool
  execution. The owner must approve the exact model and saved connection. Keep
  the same turn and Desktop route, and consume the approval when pinning the
  backup. A duplicate job cannot resume the turn while the question is pending.

- The installed PWA Voice shortcut uses ?dictate=1 and the existing scoped chat
  recorder. Consume each request once; start only in a visible standalone app
  after voice configuration is known, without busy work, calls, drafts or files.
  Never send on launch: shortcut dictation goes to an editable review with
  Continue/Cancel/Send. Preserve text and the nonce on refused/uncertain sends.
  Verify voice-shortcut, composer, dictation and PWA manifest tests; physical
  microphone/gesture acceptance remains separate from synthetic browser tests.

- Phone sharing (specs/agent-mobile-share/spec.md at the repository root) never sends:
  the installed PWA's manifest share_target posts to <base>share-target, the service
  worker bounds the form into its own mycellios-share-inbox cache (never the shell cache)
  and redirects to app?share=<id>, which the page reads once; the Android host takes
  ACTION_SEND/SEND_MULTIPLE through SharePolicy (content: URIs of other apps only, 10 MiB
  per file, 50 MiB, 20 items) and offers it only to the packaged chat route, which pulls
  bounded chunks and ends with share-done. "Share to…" lists the current Space's Micos
  (last used first) and appends to that Mico's main-chat draft and pending attachments
  through the ordinary attachment admission. Keep the manifest id/scope. Verify
  share-target, shared-content, android-share, share-to-mico, PWA manifest tests and
  SharePolicyTest; physical phone share sheets are separate acceptance. iOS is phase 2.

- Windows updates check the official HTTPS catalog and stage verified packages in
  the background. Keep unsigned, development and system-installer channels
  manual and preserve saved opt-outs for channels that support idle updates.
  Signed Windows builds pin the publisher and helper hashes in the packaged app.
  Check the running signature and the staged installer before reporting ready.
  The worker independently rechecks the subject, timestamp and trust under both
  file locks and before reopening. Only the separately qualified signed channel
  may offer idle restarts. Verify windows-update-policy, manual-update,
  update-preferences, windows-signing and windows-signed-helpers. The Windows
  release job must also check every installed executable and the uninstaller.
  Hash the locked streams with .NET. The Windows PowerShell child may lack
  Get-FileHash. The inventory fixture exercises that case and checks each digest.
  After fresh native/renderer readiness, expose a cancellable fifteen-second grace
  period. New work, unsaved state or a changed release restarts that grace period.
  Unreadable saved preferences disable automatic installation, never erase an opt-out.
  Downloads and ready/error states stay in the sidebar without blocking chats.
  Cover the app only after an explicit restart request and renderer readiness;
  preserve Cancel while waiting. A call continues until the owner chooses to end it and restart.
  Keep the explicit restart request when a background check replaces the staged
  installer. Require fresh readiness once the replacement is ready. The private
  Desktop diagnostics record the request, changes in wait reason and handoff.
  Keep an explicit retry and official download link for failed updates.
  RAKAZO_DISABLE_AUTO_UPDATE=1 suppresses background requests. Bound and
  verify catalog/payload bytes, platform, paths, versions and SHA-256; never accept
  renderer-provided installer paths. Normal updates may wait for native work; an
  explicit Restart now checkpoints owned operations and queues the same fenced Run.
  Always require the nonce-bound current main-frame acknowledgement, preserve
  stored text drafts and block in-memory work. Keep unacknowledged calls resolved
  as uncertain checkpoint results; reconcile their command receipts before mutation.
  A planned restart may restore a relay generation only from bounded private
  version/account/server/Space/session metadata after fresh identity and consent.
  An asynchronously failed helper defers that release until an explicit retry or
  a newer package; never relaunch it on every idle tick. Preserve the bounded
  local handoff-error.json process receipt when PowerShell exits without logs.
  When the direct launcher exits with STATUS_DLL_INIT_FAILED before any progress,
  result or worker log, try opening the same launcher once through the Windows
  shell in a fresh job. Wait for the worker's preflight receipt and preserve
  attachment approval and the app's commit before quitting. Record the launch
  mode. Any other helper failure keeps the existing explicit retry.
  Restart now transfers the queued policy intent to the manual controller before
  handoff, so its failure cannot leave a second idle restart waiting or retrying.
  A pending restart is cancellable. The hidden same-user helper waits for normal
  exit, installs and reopens the same profile, without copying
  files or scanning the profile in between: the NSIS fast-install journal keeps
  and restores the previous installation, and the installer never writes userData.
  Never force-stop another process, use Restart Manager shutdown or clear user data.
  Read PowerShell progress receipts as UTF-8 with an optional BOM. Retry only
  temporary Windows sharing and lock violations on progress writes. Qualify real
  Windows file contention and encoding in manual-update-helper tests. Start the
  worker through a non-detached launcher so it survives Desktop's exit.
  Canonicalize owned file paths before Windows process identity checks, including
  8.3 TEMP aliases. Retain process handles before waiting or reading exit codes,
  including for the old app so an exit during restart cannot race a PID lookup.
  Wait on the installer process handle with a deadline before checking its exit
  code and the installed version. Do not wait on the installer's entire process
  tree or roll back over an installer still running. Confirm the reopened
  window against the committed job, target version and child PID. Record failed
  relaunch separately from a failed installation.
  Keep private logs and leave Desktop open until the worker acknowledges.
  Hold the profile's exclusive active-install.lock for the worker's lifetime;
  refuse a competing handoff before quitting. Keep Windows installer launch
  checks visible and distinguish starting-installer from a running installer.
  Before acknowledging shutdown, Windows Attachment Execution Services must scan
  the exact file and enforce its download-origin policy and any owner prompt,
  attached to the owned, visible main window. Present a required prompt before
  scanning, then recheck Windows policy and rehash under the verification lock.
  Keep the app and PC online until that approval, then recheck current drafts and
  local work before committing the restart. On timeout, cancel only that launcher's
  uncommitted worker. Preserve zone evidence and reject cancelled/blocked checks.
  Only then launch the approved bytes directly, avoiding a second hidden shell
  prompt after quit. Keep the install progress window responsive through relaunch.
  Qualification Job Objects close their descendants when the command ends: verify
  interactive relaunch outside that teardown before claiming the app stays open.
  Check space on both installation and profile volumes before quitting, then
  recheck before backing up. Keep checking for newer releases while one is staged.
  Verify manual-update, desktop-update-work, composer-draft and preload tests plus
  a fresh-profile native handoff before applying it to an installed profile.
  Published Windows preview tags use the owned GitHub release's bounded
  desktop-release.json; ignore draft, legacy and headless releases. Follow only
  the owned GitHub asset URL to its exact release CDN, without credentials.
- Windows release packaging embeds desktop-build.json with the committed revision,
  tree and all three current build receipts. Windows compact resources keep
  local-server JavaScript in runtime.asar and
  native packages at real paths, with root-scoped resolution in utility/Node
  children. Never expand the complete server at startup or drop offline features.
  Windows passes a standalone builder config file: builder API overrides concatenate
  resource arrays with package.json and would reintroduce the legacy loose tree.
  Preserve base voice unpacking and check the actual packaged file count.
  Map compact native node_modules as a separate resource root: the builder's
  resource filter unconditionally skips a root directory with that name.
  Fast installation journals a same-volume installation snapshot, retains the old
  uninstaller, registration and shortcut recovery, and never moves userData.
  A first installation (no app in the fixed folder) skips the helper entirely.
  fast-install.ps1 must also run in ConstrainedLanguage, which WDAC/AppLocker
  impose on managed PCs: cmdlets, string methods and Windows executables only,
  no .NET method calls. Its test runs every case in both language modes. The
  in-app manual-update helper needs Add-Type and cannot run there; it fails
  with its retry and download link, and the installer remains the update path.
  Qualify compact-resources, fast-install, the real local server and timed NSIS
  legacy upgrades; report hosted timing separately from physical-PC acceptance.
  Compact Windows payloads use ZIP32/Deflate; afterPack bounds the actual file
  and directory count and total bytes before NSIS. Keep loose legacy payloads on
  7z, reject ZIP64-sized inputs and retain the measured installation-time gate.
  Disable differential payload generation for ZIP, then generate the standard
  standalone blockmap with the pinned builder; never append it to the EXE.
  Windows local PostgreSQL uses bounded pg_ctl readiness and exit status with
  ignored process pipes. Keep the profile lock if shutdown fails.
  desktop-windows-release.yml builds
  release branches/manual runs without publishing. A matching integrated Desktop
  tag can publish, or desktop-windows-promote.yml can promote an already-qualified
  run from main without rebuilding. Require its exact revision/tree, checksums and
  installer receipt; never promote an older tree over newer main changes.
  Never replace an existing release. Do not bump the Desktop version in feature
  work: write changelog.d notes and desktop-auto-release.yml picks the version.
  Keep the native runtime pin and other platform channels intact.
  Operator-requested workflow_dispatch expedited releases retain the real build,
  artifact identity and packaged-startup gate, but record optional tests/installer
  timings as NOT RUN and qualifiedInstallation:false. Never claim a measured time.
  Verify desktop-release, published-desktop-release, manual-update and
  prepare-desktop-version tests; a signed-out packaged startup does not qualify
  account login, real video generation or physical multi-device inference.
- Workspace navigation uses the single rail and per-account/Space pins. Marketplace
  reuses the existing connection and skill services; preserve multi-account editors. Its
  menu collapses from a persistent header control, with a device-local preference.
  Hide only navigation; keep active apps, editors and drafts mounted. Preserve
  keyboard focus, mobile access and the native caption-control clearance.
  Library shows chat attachments and Mico outputs from the existing artifact index.
  Preserve Space scoping, artifact deep links, version history and previews.
  Inbox entries refer to ordinary Mico task threads through taskBotId and the
  mico-task key namespace, never a parallel execution engine. Keep ?task= for
  owned task conversations and ?inbox= for the inbox selection. Archive and sends
  share the exact thread lock; uncertain sends retain their original nonce.
  Rejoin an in-flight task start on return within the same account and Space.
  Do not report delivery before a receipt or retry an uncertain start automatically.
  Recover pending attachment labels from the existing references after reload
  without persisting file names. Restore refused work to the selected Mico.
  Check use-task-inbox, TasksWorkspace and composer-send-failure for delayed
  responses and Undo. Check task actions in i18n-catalog across UI locales. Archive
  lives on threads.archivedAt; task_inbox.archivedAt is only a mirror written for
  rollback and the reminder index. A send from a Mico tab or from Tasks restores an
  archived conversation inside that same transaction, keeping history and read
  state; a conversation being deleted refuses it and stays out of Tasks.
  Discover existing named task conversations into inbox metadata in bounded,
  owner/Space-scoped batches without starting Runs or replacing archive/read state.
  Exclude routine/workflow/main threads and interrupted inbox starts. Completed
  turns remain reviewable until archived. Verify verify-task-conversations-db.ts
  and the task section/navigation tests when changing this bridge.
  Follow-up uses InboxTask.pinned/remindAt and existing read cursors. Separate new
  replies from read conversations awaiting continuation. Keep the seven Tasks
  sections; a conversation with no finished turn sits in Waiting, never To continue.
  Rows take the thread outcome before the last run (red failed/stopped, amber when
  the person is needed, always with words) and mark conversations the Mico opened.
  Questions stay answerable inline; "Answer in the chat" opens ?task=&m= at the
  question. The detail panel resizes (320 px for it and the list, width kept per
  device) and Open on a pending start commits it at once. The existing worker
  reconciler claims due reminders; no model Run or Credit charge. Archive cancels
  reminders, rescheduling invalidates queued notices, and delivery rechecks owner,
  membership and notification/privacy policy. Preserve UTC instants through Web
  Push outbox SQL and epoch-based job scheduling. Verify the focused route/DB
  verifier, follow-up UI, notification and section tests for changes.
  Calendar and usage queries remain bounded and owner/Space scoped; unknown cost
  stays unknown. Workflow condition branches retain the existing worker semantics.
  Verify scripts/verify-workspace-sync-db.ts and verify-workspace-sync-ui.mjs;
  the browser fixture uses synthetic RPCs and does not qualify real agent execution.
- Hosted Lens guidance requires MYCELLIOS_LENS_ENABLED=true, MYCELLIOS_LENS_SERVICE_KEY,
  MYCELLIOS_VOICE_WALLET_SECRET and the signed /managed/lens wallet route. Require
  explicit credits-v1 consent and one session per authenticated account per process.
  Keep native control local. For the separate private pilot, only the configured
  MYCELLIOS_DIVE_USER_ID can open /api/dive/live with an owned Mico and
  MYCELLIOS_DIVE_API_KEY on the server. Use a free-quota-only Singapore key.
  Keep the private pilot separate from calls, Credits, chat history and human-only PC sharing. Use
  browser-selected display capture and 16 kHz PCM. Hosted sessions request a JPEG at speech
  start and refresh during active voice control at most once every 1.1 seconds
  (256,000 base64 characters max, in messages below 64 KiB). Stop at 10 minutes, 40 turns or USD 0.10 reported
  list cost. Dev has no attempt count limit. Keep the hosted pilot at ten
  attempts per API process and allow only one concurrent session in either mode. These checks are not an account billing guarantee.
  In a seeded, stopped Mycellios Dev profile, pipe the key on stdin to
  `npm run dev:desktop -- --headless --dive-stdin`. Only that preview owner
  can use Mycellios Lens. Never inherit provider keys into the development environment.
  Full-screen control is opt-in only for the local seeded Mac/Windows preview.
  Keep the desktop tool absent from hosted and view-only sessions. With explicit
  control=workspace opt-in, stop on repeated states or cycles instead of a fixed
  task step count. Keep session receipt, duration, turn and spend limits. Require
  a fresh frame and single-use continuation per action. Reject stale continuations
  and stale target indices on new orders and allow one fresh decision without executing the rejected call. Local input=hybrid
  uses manual turns for both voice and typed requests. Render typed turns with
  local speech and retain exact spelling. Never submit silence for a new request.
  Stream voice only during
  local speech detection. Treat sustained low, fluctuating background noise
  after speech as a pause and recalibrate before the next order. Hybrid captures once at the speech pause and checks
  a fresh local screen after each action. Plain searches return the local tool
  result without a second audio commit. Use inspect for visual follow-ups.
  Otherwise skip uploads only for an exact match
  to the last JPEG sent in this session under 15 seconds ago. Hybrid defaults
  to compact video (MYCELLIOS_LENS_VIDEO_DETAIL=full for fine detail).
  For hybrid visual continuations drain and bill the tool result before
  committing a separate image turn. Discard pending views on interruption.
  Prefix post-action image uploads with PCM. Keep hosted VAD post-turn frames local.
  Drain and bill the previous reply before a correction. Switching to text
  releases the microphone without reopening screen sharing.
  Never include arbitrary UI text or clipboard contents in tool output. Recheck
  focus and use unique editor literals for select/copy. Only move supported
  foreground windows. File moves require separate files=selected opt-in, one
  selected ordinary file from Desktop, Documents or Downloads into an existing
  child directory, with exclusive creation and no overwrite. Shortcuts use
  fixed commands for supported apps only. Browser arrows are unmodified keys.
  For requested browser arrow sequences, bind one billed direction to each
  fresh frame in manual mode. Disable other tools during the sequence and restore
  the normal session settings on the next request. Respect explicit move counts.
  Windows and macOS may reuse the arrow-only worker for six idle seconds. Check focus
  on every key and terminate on cancellation. Reject duplicate screen/direction pairs. Close pinned markers on revocation.
  Document PiP shares the live session. Ctrl+Alt+L stops local control while
  available. The optional Ctrl+Alt+Space listener uses the authenticated local
  WebSocket without opening the provider, spending trials or starting capture.
  No per-action prompts. Revoke on pointer takeover during animation. Abort on
  interrupt, pause, mute, revoke or disconnect. No shell, arbitrary URLs or keys.
  Bind each action and its arguments to a single response ID. Late captures
  never enter a closed audio buffer or authorize pointer actions. Click only
  a listed navigation button/link reidentified after animation via AX or UI Automation.
  Mac activate/fill resolve unique visible labels locally in supported apps,
  recheck the window and target after animation and fill blank fields only.
  Named steps use local verification for known labels. Request inspect for new
  visual decisions. Allow one new view for a missing label per spoken order,
  never automatically replay an action or retry a denial.
  On Mac Chrome, open_image rechecks the same AXImage in web content, uses only
  the native Open Image in New Tab menu item and selects the sole new tab.
  Never press the image's surrounding link or accept a URL from the model.
  Convert JXA Accessibility attribute references with ObjC.castRefToObject before
  unwrapping them. Verify native button detection and cancellation on macOS.
  Show the click-through Lens pointer only after consent and dismiss it before
  the final target check. Keep the stationary marker for reduced motion.
  Mac Dev shows a click-through status panel during hybrid full-screen control.
  Pass only state codes to the panel and stop it on revocation or disconnect.
  Check dive*.test.ts on API/web and the Qwen call regressions.
- Hosted Mico calls prefer Qwen 3.8 Omni Flash Realtime when the API has
  MYCELLIOS_OMNI_VOICE_API_KEY (dedicated DashScope Singapore) and the native
  wallet secret. Do not reuse Lens credentials. Use /v1/managed/omni and
  omni-v1 signatures, half the available balance and at most 0.20 Credits
  including the standard 4% fee. Set MYCELLIOS_OMNI_CALL_LIMIT_MICROUNITS
  on the coordinator for a separate operator ceiling. Count each validated
  response usage once, including history. Never estimate missing tokens from
  time or bill unreported cancelled output. Keep Tina, Katerina and Ryan
  samples aligned with device preference slots.
  Without Omni, Mico calls use Qwen Audio 3.1 Realtime Flash in Credits Spaces
  when MYCELLIOS_QWEN_VOICE_API_KEY supplies a dedicated server OpenRouter key.
  Hosted calls use MYCELLIOS_VOICE_WALLET_SECRET shared only by the API and
  coordinator to sign /v1/managed/voice with the user account. Use the native
  wallet exclusively there. Standalone deployments can use Agent billing.
  Respect explicit voice choices and MYCELLIOS_REALTIME_CALLS=false. Authenticate
  /api/voice/realtime/qwen and check Origin and owned Mico before streaming
  mono PCM16 at 24 kHz in 40 ms frames from the browser. Convert microphone
  frames to 16 kHz in the relay and live probe. Preserve 24 kHz playback.
  Trim only leading near-silence in the first Qwen reply packet. Preserve
  the full greeting, quiet speech onsets and all subsequent packets.
  Retry a transient upstream handshake only once before ready within the
  original deadline and hold. For OpenRouter reserve up to half the balance or
  0.10 Credits, whichever is lower. Stop at the hold (4008) or the duration
  on the reservation (4009), whichever comes first. Only a hosted receipt can
  extend Qwen calls to 30 minutes. Keep 15 for standalone or older receipts.
  Warn once at 80% of the reservation. Never open a new hold on reconnect. Settle
  the cumulative openrouter.session.cost once, capped at the hold, without
  margin. Never add cumulative reports. Missing totals stay pending.
  Keep the Qwen voice preference on the device. Validate aliases against the
  shared allowlist and apply the voice only in the first session update.
  Play bundled previews without opening a billable session.
  Qwen can greet once with tools disabled. Reattach only an authenticated,
  detached connection to the same user, Space, Mico and link within ten
  seconds. Never reopen a hold, replay audio or retry a send on resume.
  Walk mode uses a foreground wake lock where available. Keep Android capture
  foreground-only. Let farewell audio finish unless interrupted.
  Qwen streams ordinary conversation directly with automatic tool selection.
  Route private data, live lookups and actions through the existing tools only
  with fresh speech from the same turn. Disable tools while voicing a result
  or notice and restore automatic selection on completion or interruption.
  With serial delivery, acknowledge each result once, bind updates to their
  originating tool and wait for local playback to drain before the next notice.
  A missing heartbeat can detach a stalled socket (4100). Ignore old peer
  messages after a resume. Active audio also keeps the connection alive.
  Allow monitored reconnects beyond the 10 s idle deadline of a stale peer.
  Resume with unacknowledged results followed by running tool IDs. Report
  missing deliveries as uncertain and never resubmit the original request.
  read_conversation with scope=call may only return bounded, sanitized earlier
  speech from this call. Quotes never authorize new work or verify completion.
  For a partial reply, keep only its position. A request for the next part
  re-reads the same saved reply IDs from the original run and conversation.
  For a queued follow-up, wait for its run.steering.claimed event and read
  only saved replies from that run at or after the claim's nextMessageSeq.
  On Qwen hangup, save final user transcripts and completed spoken replies in
  a separate private task thread. Link it from an extractive recap in the owned
  Mico main chat in the same transaction. Never persist audio or tool payloads.
  Use the existing memory review policy and budget. Check voice-call-history
  on isolated PostgreSQL alongside voice-qwen.
  The opt-in WebRTC route (specs/realtime-mico-calls/spec.md) uses the
  person's OpenAI voice key or MYCELLIOS_REALTIME_CREDITS_API_KEY with a
  server control socket metering OpenAI usage at list price. Never another
  person's payer, never a key in the browser; the speech model gets four tools (ask_mico, read_conversation,
  answer_request, end_call) that RealtimeCallTools runs in the person's client through the
  ordinary thread RPCs and the call's client nonce. A send needs new transcribed words
  since the previous send, runs once per provider call id and is never retried when
  uncertain; answer_request is only allow/deny and must match spokenApprovalAction on the
  person's own last words. Web voice approval requires a plain request, an exact
  playback transcript, completed audio and a 750 ms guard before speech starts.
  Qwen must signal audio_complete and drain the local queue. Use on-screen
  review for additional card details. In turn-based calls, require the player's
  completion signal and a fresh recording. An idle player can also mean Stop.
  Never decide from interim Web Speech, even after a pause. Match a reloaded
  request by message ID, owner and exact content across event cursor changes.
  A failed WebRTC start can continue on a turn-based call, except after a
  microphone denial, which always requires a new user action.
  For Qwen in VoiceConversation, offer a manual live retry and switch to standard
  voice only on request. Separate operator rejection (4014), provider funding (4015) and user Credits (4002).
  With toolFirst, automatic WebRTC responses require a tool and use text only.
  Request audio only for the current turn after all tool outputs, or for a greeting
  or notice. Interruptions discard pending speech without retrying the work.
  For the separate paid Qwen probe only, set OPENROUTER_API_KEY and run
  `node --conditions=development --import tsx scripts/verify-qwen-live.mjs <synthetic.pcm>`
  with a synthetic Spanish calendar question (24 kHz mono PCM16). For direct
  speech use a synthetic question about the capital of France and append
  `--direct`. This verifies
  the provider against fixture data, not an installed call transport.
  Web and native turn-based calls recognize standalone Spanish and English
  farewells on final transcripts. A farewell never authorizes another action.
  In turn-based calls, Spanish single-word interruptions require a final transcript
  and are ignored if heard in recent playback. Check barge-in and echo tests.
  Native calls cancel pending recorder startup and their own speech on hang-up.
  Ignore replies from retired subscriptions and completions of superseded speech.
  Silence thread narration during any call. After a voice turn, wait for a typed
  turn on a separate run before resuming narration. A shared run can mix private
  call content and typed requests, even when the reply follows the call marker.
  Only the current recorder may reset the device recording mode.
  Live hang-up releases audio immediately. Track send, followUp and answer by call ID
  so the caller-side endCall RPC follows outstanding writes. Never retry uncertain
  work or treat hang-up as consent. Bound the permission probe during ringing
  and stop late streams. Check call-pickup, call-session and threads.endCall regressions.
  Direct voice turns subscribe from the pre-send cursor. Events wake a scoped
  read of saved replies from the accepted run, never speech from unconfirmed drafts. Never announce a cancellation, pending input or missing result
  as success. Exclude progress and subagent drafts when recalling prior turns.
  Live calls return
  a still-working notice after a 900 ms wait and watch for completion.
  Keep the live session outside task navigation and bound to its original
  account, Space, Mico, thread and RPC. Follow only accepted run IDs, including
  any later input on the same run. Never attribute queue-holder replies to it.
  Keep the paid live switch explicit and visible in the main Voice settings.
  Verify voice-wallet, voice-qwen and steering-replay (including isolated PostgreSQL),
  threads-follow-up, voice-realtime, realtime-call(-tools), call-session and voice-scenarios tests;
  fixtures do not qualify a real provider session, microphone or latency.
  Check the offline browser flow from src/agent with
  `node --conditions=development --import tsx scripts/verify-live-call.mjs`.
  Add `--soak` for a real-time 30-minute synthetic call or `--output=<dir>`
  for local screenshots. Use isolated PostgreSQL for voice-qwen-wire.
  While a voice conversation is open and the main window is unfocused, minimized or
  hidden, Desktop shows a focus-less always-on-top pill (voice-overlay.ts) mirroring
  name, phase, mute and level, and turns off the main renderer's background
  throttling until the conversation ends. Only the owned main frame publishes its
  bounded state; the pill sends back only mute, end or open. Verify voice-overlay
  and preload tests.
- Dictation into any app (Settings → Voice, off by default) lives in Desktop's
  `system-dictation*.ts`: hold the global shortcut, or tap to start and finish. It uses
  only the local models of LocalVoice, never a network or paid route, and never stores or
  logs audio or text. Do not add a key listener: `system-dictation-keyboard.ts` only polls
  the shortcut's own modifiers while a dictation is held. Paste only into the window that
  was focused when the person finished; otherwise leave the text on the clipboard, and
  give the previous clipboard back only while it still holds the dictated text. The pill
  has its own session with microphone access and never takes focus. Wayland and macOS
  without Accessibility toggle or copy instead. This is an original implementation: the
  reference app's PolyForm Noncommercial code must not be copied. Verify system-dictation,
  preload and SystemDictationSettings tests, `e2e/system-dictation.spec.ts` and, on Linux
  with the pinned Parakeet files, `node apps/desktop/scripts/verify-system-dictation.mjs
  <voice-models directory>`. Windows and macOS key access needs a physical PC.
- Live transcription in turn-based calls (specs/realtime-mico-calls/spec.md) stays off
  unless MYCELLIOS_LIVE_TRANSCRIPTION=gemini. The API relays browser PCM over a same-origin
  WebSocket (/api/voice/live-transcription, exact trusted Origin, session, owned Mico in the
  Space) to Google's gemini-transcribe-live-1 with the person's own Gemini key, stored as a
  transcription-only voice credential: never in VOICE_CATALOG, never the default voice or a
  call's payer, no Credits. CSP stays connect-src 'self'; the key never reaches the browser.
  Log codes only, never audio, text, key or upstream URL. Partials drive only the caption
  and interim barge-in; sends, spoken approval and farewells act on final text. The
  MediaRecorder clip keeps recording, so any live failure falls back to /api/voice/transcribe.
  Verify voice-live-transcription, gemini-live-transcription, live-transcript-assembler,
  live-transcription, dictation-live and call-session tests; fixtures do not qualify a real
  Gemini session, microphone, latency or the hosted proxy's WebSocket upgrade.
- Continuous voice keeps its immutable Space/task client and stops its owned audio
  resources on close. Track the accepted turn by run and task ID so an older
  chat failure cannot stop the microphone or speak an unrelated reply.
  Groups get the same voice conversation, as the reference app's channels do
  (behavior reference only): it sends to the group target, so the server's
  deterministic routing picks the members. A returned run ID can belong to
  earlier work. Confirm each member's start against the voice message and
  nonce before reading their answer. Each member's reply uses their own voice
  once their run ends (lib/group-voice.ts). A failed member stops voice only when nobody
  answered. The panel shows the member speaking or working, else the lead, and
  dictation is authorized for the lead. "Read new replies aloud" (or a member's
  autoSpeak) reads, once, the first finished answer to the person's newest group
  message, preferring a member that message named; never member-to-member turns,
  and not while a voice conversation is open. Verify group-voice
  and VoiceConversation tests.
  Manual playback reads only the visible final answer in the author's voice.
  Disclose a provider before starting, respect local speech selection and keep
  Stop available through preparation and playback. Check reply-playback, tts,
  voice and group-chats. Do not interrupt a call or dictation with narration.
  Native speech preparation is explicit and verifies pinned
  files. Keep standalone Node, its license, optional native modules and Windows
  Job ownership in packaging; never replace them with a renderer-selected runtime.
  When changing the Desktop build Node version, pin the matching upstream LICENSE
  digests for Unix (LF) and Windows (CRLF) in node-runtime-license.mjs.
  Check node-runtime-license.test.mjs and compare
  the packaged file with the official runtime distribution offline.
  Browser tests do not qualify microphones, model inference or native installers.

- Windows installers explicitly include Koffi's win32-x64 optional native module
  under resources/koffi/win32_x64. Preserve this loader-supported fallback even
  when dependency collection misses optional packages. Use the native 7z NSIS
  payload: the full resource tree exceeds ZIP32 and nsisunz rejects ZIP64.
  Verify windows-installer tests and a fresh-profile packaged startup before release.

- Private Apps stay disabled in production builds. Local development keeps its
  preview; packaged private qualification requires both VITE_MYCELLIOS_PRIVATE_APPS=1
  at web build time and MYCELLIOS_PRIVATE_APPS=1 at native launch. These release
  flags never replace the account, Space, PC consent or revision admission.
  The qualified built-in Video Studio has separate released availability; its
  projects remain private and it does not admit arbitrary app bundles. Operators
  can disable it with VITE_MYCELLIOS_VIDEO_STUDIO=0 (web build) and
  MYCELLIOS_VIDEO_STUDIO=0 (native launch). Keep both existing admission guards.
- Account-PC shutdown ignores late status callbacks after quitting. Verify
  account-computer-background tests; repeated stop and pending refresh completion
  must not rewrite Windows startup preferences during shutdown.
  Disposing desktop companions removes their renderer handlers and bars late
  publishes, saves and display callbacks from reopening windows. Verify the
  desktop-companions tests and Electron process exit on Windows.
  Isolated RAKAZO_PERFORMANCE_USER_DATA qualification profiles never write the
  installed application's Windows startup preferences.

- Apps opens its catalog in Marketplace and launches Video Studio through the
  Shell overlay. Preserve the chat draft and scope. The Apps catalog uses compact responsive app cards with real compositor scene samples; keep browser versus Desktop availability explicit. Personal app covers reuse owner/Space-scoped artifact versions with revision checks. Uploads accept bounded PNG/JPEG/WebP only. Generation opens an independent Mico task on its existing model/tools; persist and reuse admission nonces, never auto-resubmit, and require explicit application of an actual returned image. Verify app-covers and app-cover-generation tests. The private Video Studio v1 definition is in Desktop assets,
  with a fixed native driver and owner/Space/device-private projects. No app HTML,
  executable commands or paths are accepted from the renderer. Keep script/media
  revisions, review binding, actual artifact checks and existing PC consent.
  Cloud, catalog publication and cross-device project sync are not implemented.
  Qualify the app validator, native studio tests and `scripts/verify-apps-studio-ui.mjs`
  through compilar.ps1. `--codex` additionally uses the PC's real provider session;
  the ordinary fixture otherwise uses a manually entered script, not fake AI.

- Development projects group independent existing Mico task conversations through
  owner/Space-scoped metadata, not cloned bots. Native repository paths stay in
  the native profile. Project conversation admission verifies the exact owned
  thread and provisions a distinct Git worktree before sending; ordinary Mico
  threads keep their existing route. Never reset a source repository, import its
  uncommitted files implicitly or merge task changes automatically. Keep review
  drafts, native preview generations and runner keys scoped to the conversation.
  Parallel native project runs require owner/Space metadata plus the exact native
  worktree-v1 binding. Use per-conversation computer lease keys, retain their run
  fences and block shared screen/browser tools in both offering and execution.
  Ordinary/legacy computers retain their existing computer leases.
  Admitted native task roots use dedicated path mapping without changing the
  saved Team assignment; never prefix their commands/files with bots/<mico>.
  Namespaced computer lease keys are not Mico identities: preserve their exact
  DB fence and resolve the owned native conversation for Stop/crash teardown.
  Wakeups must check the conversation's key, not serialize the whole Mico.
  New worktree basenames use 128-bit hashes to fit Git for Windows' internal
  metadata paths; recover existing full-hash receipts without moving owner files.
  Verify projects API/RLS, project-workspaces, project-conversations-ipc,
  host-task-project, task-thread-scope and native-computer-execution tests, plus
  scripts/verify-projects-db.ts and scripts/verify-projects-ui.mjs locally.
  scripts/verify-projects-desktop-real.ts is an explicit opt-in qualification:
  isolated profile/database, existing unexpired subscription credential, real
  native bridge and two barrier-synchronized tests. Run it once through the shared
  queue with --allow-real-model; never nest the queue in its child test commands.
  Its private PostgreSQL cluster requires UTF8 and a stored Unicode round trip.
  Windows command pipes use overlapped I/O with early error guards. Output loss
  records an unknown outcome, not success or permission to replay the command.
  A sandboxed Windows wrapper signals readiness on a separate pipe. Send the
  command only after lowering integrity succeeds. Refuse on startup failure.
  Verify desktop-sandbox-command, desktop-process-tree and native-command-journal.


- Mico Work controls reuse revisioned delegation controls and durable teardown.
  Private chats can receive one return per newly settled child while independent
  assignments continue. Keep the original request open, preserve conversation
  scope and tool admission, and verify partial returns on isolated PostgreSQL
  with scripts/verify-autonomy-waits-db.ts.
- A delegated first turn parked before execution for its PC yields its slot and
  resources. Recheck reservations under the work lock after the PC returns and
  before execution. An already-started turn keeps its reservations while paused.
  Verify the isolated PostgreSQL autonomy script.
  A task whose current turn waits for its owner's answer (`waiting_input`) holds no
  reservation either (a `waiting_takeover` does: the person uses the machine); when
  the answer resumes the turn, `holdResumedWorkRun` takes them again and puts the run
  back in the queue unchanged while another task holds them (executor, 15 s retry).
  Verify `scripts/verify-resilient-work-db.ts`.
- The delegated queue projects dependencies, reservations and Mico capacity using
  dispatch rules. Known holds stay out of the ten-minute stall notice. Dispatch
  before the bounded rotating notice scan, and recheck the hold before delivery.
  Queue start, actual execution and result return are distinct in AwaitingReplies.
  A person-started turn that delegates ends with one short line naming who does
  what (delegation-report.ts writes it when the model stays silent); only silent
  event waits park quietly. A return may send message_user at once, within the
  per-run cap. The turn that closes the request (task_return of a root task, or a
  bot_message answering it) gets closingReport: an empty or NO_RESPONSE reply is
  asked again once, then replaced by a work_status summary with failures first,
  never "done."; it notifies (answersOwner), intermediate Mico turns do not.
  WorkContinuation also asks once to back a "I'll report back" promise with
  await_event/schedule_create or drop it. reconcileWork leaves one task_report
  system card per returned assignment in a private requester thread (nonce
  delegation-report:<child>). A turn after a host-ended one (failed, or cancelled
  with an error) gets hostStopNote. Verify delegation-report, host-stop-note,
  finish-check, work-continuation, executor-delegation-reports and
  scripts/verify-resilient-work-db.ts.
  Keep command/workflow/delegation tools in the canonical built-in registry so
  saved tool blocks remain enforceable. Pi shell parameters retain the declared
  bounded timeout, including its description and validation.
  Pi concurrency is admitted atomically per Bot and serialized per thread; a Pi
  Mico's main chat is its own lane outside its 1-4 conversation slots (claimMicoRun,
  delegation capacity), so it never waits behind side work. Native engines get the
  same lanes by default, as the reference app does; MYCELLIOS_NATIVE_CONCURRENCY=0 (or false)
  on API and worker returns them to one turn in total, main chat included
  (specs/native-engines/spec.md phase 4). While on, Codex, Claude Code and OpenCode get the same lanes (micoRunsLanes) and side-
  conversation private lane, while a generic ACP agent stays single-turn. Either way a
  separate-browser routine turn that runs on its server workspace with a Pi model
  (routineBrowserRunsOnServer/isServerRoutineRun in slotRunsWhere) neither takes nor waits
  for a native Mico's slots; one already begun elsewhere keeps counting. Each run keeps
  its own session folder, CLI process and MCP bridge token; Desktop bounds turn CLI
  processes per PC (NativeProcessSlots, default 6) and a turn above it waits visibly. The
  Desktop relay's unchanged lanes still deliver at most 2 agent runs per Mico and 4 per API
  instance; further admitted turns wait unclaimed there, as Pi tasks do.
  For engines with concurrent lanes, main, group and external chats can start
  without the computer while another thread holds it for human takeover. Keep the reservation
  exclusive and defer computer access until a tool requires it. Same-thread waits
  and approved actions awaiting replay must not use this exception. Keep an
  approved local video queued until the computer is free unless its attachment
  already exists. A video quote alone does not require that reservation. Check
  run-wakeup and executor-native-concurrency tests.
  Private Pi and native tasks reserve the existing computer lease
  before computer/file/command tools, never share it between runs, so screen and browser
  tools stay serialized. On dedicated desktops a confirmed foreground inspection
  can release its lease before the turn ends. Reacquire a fresh fence before
  further computer use. Keep overlapping writes, background commands, projects
  and screen control exclusive. Acquire the desktop before publishing a takeover
  card or pausing for screen access. Pi batches containing request_takeover run
  sequentially so later tools cannot start while screen access is being granted.
  Keep unrelated batches parallel. Contention must not replay previous commands
  or fail the turn. File sharing, native image generation and local
  animation report COMPUTER_BUSY on contention before reading, reserving a
  generation or rendering. Validate the animation card and check for an existing
  receipt before requesting the desktop. Verify executor-native-concurrency and
  scripts/verify-native-concurrency-db.ts with both switch
  states, native-process-slots and the native runtime/Desktop engine tests. Workflows reuse
  existing Micos, owner/Space RPCs and the existing reconciler, freeze graph versions
  and persist private step runs. Stop commits cancellation and process teardown
  receipts together. Verify workflow contracts, affected wakeup/control tests and
  the synthetic PostgreSQL/browser acceptance scripts through compilar.ps1; never
  use production accounts, credentials or models in these fixtures.
  Workflow approvals pause admission of new steps. Independent branches join only after their
  inputs settle; stop, rejection and failure preserve exact teardown receipts. Workflow
  launches from an owner's private chat (run_workflow) pair the execution with an event
  wait in the same transaction, and only when the owner's original message names that
  workflow as an instruction (requestedWorkflowRun). A return can launch it from that same
  message after verifying its conditions. Enforce the saved revision and reuse the exact
  execution on retry; read_workflow_run lets the returned turn check actual outputs and
  the wait card links the execution. Verify workflow-tools and event-waits tests. Workflow
  history keeps 50 revisions, and restore writes a paused version. Signed workflow webhooks
  authorize only the revision the owner enabled; secret rotation is immediate and concurrent
  deliveries share an execution bound to the sender's id. Workflow answer receipts bind the
  run lease. A corrective turn offers only the answer tool and does not replay the instruction.
  A bounded loop has one entry and exit, and never resets work outside that region.
  Slack workflow mentions require an active owner-linked workspace/channel. Deduplicate by
  installation, channel and message in the workflow execution transaction. Post only completed
  Output steps through the durable messaging outbox, scoped to the original Slack thread.
  Portable workflow drafts omit Slack workspace and channel IDs. Verify with verify-workflow-thread-db.
  Explicit Output destinations follow specs/workflow-output-messaging/spec.md. List only the
  Space owner's linked chats, verify the binding at enqueue and delivery, and keep one outbox
  row per execution and Output step. Step tests send nothing. Keep provider credentials in
  the existing messaging adapters and default Slack replies in the original mention thread.
  Workflow templates create paused, unassigned drafts. Step tests and restarts create a
  new execution from the current saved version and reuse only settled checkpoint data.
  Keep original run IDs and authorization receipts in their source execution. Ask
  for upstream approval again, fence cleanup, and retry uncertain requests by nonce.
  Verify the synthetic workflow PostgreSQL and workspace browser fixtures.
  Video steps use the opt-in managed media catalog and pause for an owner-approved
  quote of the frozen prompt, model and duration. Keep the quote bound to the payer
  and reserve execution to the existing wallet. Recovery reads only the recorded
  purchase key. Pass the private MP4 to downstream Micos through workflow artifacts.
  Verify the video approval UI, workflow contracts and isolated PostgreSQL workflow fixture.
  Workflow thread ownership queries project only userId/spaceId from a Run actor;
  preserve execution identity and verify scripts/verify-workflow-thread-db.ts.
  Portable workflow files follow specs/portable-workflows/spec.md. Import assigns
  new owner/Space artifact references, saves a paused draft and leaves Micos and
  channels for local assignment. Recheck ownership at dispatch and bind the
  attachments to the run's source message for the existing Mico input path.
  Delegation from ordinary Mico tabs uses internal work scope; explicit project
  delegation keeps its independent native project binding and admission.

- Settings uses one searchable full-viewport account/Space shell, with a fixed
  section header and independently scrolling content. General contains device UI
    preferences; Profile owns identity/security and its visible Usage and costs
    section. Legacy settings=usage focuses that section in Profile; keep
    usage bound to its selected Space RPC client and retain usage/cost search
    aliases on Profile. Micos opens the existing per-Mico
  editor and its canonical skills editor. Keep Models, Voice, Approvals, Memory, Usage,
  Computer, Mobile and Updates connected to their existing services, with Billing
  and Logs gated by capability. Search matches field aliases and accents; Escape
  clears a query before closing. Profile, model, voice, memory, Mico, MCP and API
  key drafts use the shared leave guard, including the one-time key display.
  Saves block navigation while pending. Do not duplicate account
  connection editors or cross a Space boundary with the current Space's client.
  The account provider directory uses the existing main role for its compact
  default selector. A connection does not pick a default model. Keep host
  discovery and installation scoped to the existing grants. The server's ACP Registry
  listing is read-only metadata (plus each entry's engine and verified/manual install) and
  supplies no executable commands; a PC installs only from its own registry read.
  OpenCode is listed as a built-in engine even without a host grant. Its detail
  reads actual availability and offers the managed download only when granted.
  Zen and Go connections use the account API model path, separate from the
  isolated native engine selected per Mico.
  AntSeed shares the built-in provider detail layout and groups the account's
  AntSeed gateways. Its detail reuses endpoint-bound credentials and the model
  catalog editor. Changing gateway models never changes the account main role.
  Account notification levels and per-Mico overrides use notifications.saveSettings
  and the shared notificationAllowed policy for both live and push delivery.
  “If I’m needed” allows requests and failures including routine connection errors.
  Keep explicit task-reply opt-outs. Only recurring timer reports can mark a plain
  completion silent or omit an exact all-clear while retaining the chat message.
  A request reminder uses the original waiting event and a separate Web Push receipt.
  Check request-reminders, executor-routine-runs and web-push.postgres on isolated PG.
  The matrix shows Mico inheritance and the server menu pauses only this device.
  Account off and account pause take precedence. Device enable/preview/sound/pause
  preferences stay local; task-alert switches save through
  the owned Space RPC and remain an additional gate. Hidden previews never reveal
  reply text or names. The service worker persists device preferences beside its
  account binding, applies them after restart and clears them on sign-out. Account
  status failures must not fabricate saved defaults or report a test as delivered.
  Desktop uses the optional named notifications bridge in native main; retain
  at most 50 alerts, validate main-frame origin and internal chat targets, and clear
  them on account/window changes. Keep the Windows AppUserModelID aligned with
  the installer. Older clients retain the browser Notification API; web clients
  use the active service worker where available. Suppress notices while a same-account tab is
  focused. Click destinations must stay inside the deployed app and the target Space.
  A focused conversation plays a short cue after a persisted reply completes.
  Honor the device sound, mute and attention settings and the Mico's preference.
  Off-thread activity checks are scoped to the current Space and run only while away.
  Closed or suspended clients enroll in Web Push with existing OS permission and
  the device's reply-notification setting. Never prompt outside the user's gesture.
  Installed mobile web apps offer the OS permission from a dismissible chat prompt.
  Web Push is backed by encrypted,
  session-bound subscriptions and a durable outbox. Configure the same stable VAPID
  identity on API and worker. Never record subscription endpoints or payloads in logs.
  Explicit, confirmed sign-out clears the local worker account binding and native
  alerts; closing a tab/app keeps its background subscription. Reconcile actual
  subscription/key state instead of trusting only the server registration flag.
  The push worker uses event-specific copy and bundled notification artwork. Put
  later icons in avatarArt so installed workers with the original allowlist
  still deliver the notice with the generic mushroom. When
  previews are off it displays a generic mascot and hides conversation identity.
  Refined failure kinds (not_started, helper_failed, usage_limit, sign_in from
  runErrorNotice) and pc_away (a PC that work waits for, no run: `pc-away:<notice>`
  outbox rows) travel as `detail` beside a base kind old workers accept. Turns
  another Mico started (bot_message, delegated_task) finish without notice or cue,
  except the turn that answers the person's request (answersOwner); a turn that only
  announced a delegation sends none. Their requests and failures still alert. A group notifies once, from the last
  member turn, while unread (groupWorkEndedWithUnread). The account taskReplies
  switch only silences finishes/failures of non-routine task conversations. An
  indefinite pause stores NOTIFICATIONS_PAUSED_UNTIL_RESUMED. notification_requests
  records request notices; one sweep claim queues the version-2 close only to
  devices with sentAt, never Apple endpoints, plus a normal-priority Android close
  for the matching request. Closes skip the presence hold. Pending Leadflow
  decisions only check focus in the destination session. Other alerts check all sessions.
  Regenerate the small PNGs with `node packages/ui-tokens/scripts/export-notification-art.ts`.
  Qualify delivery and the destination on an installed PWA on a physical phone.
  Mobile boot/resume only refreshes prior opt-ins; request OS consent from settings.
  Android creates the stable default channel before registration. Pin asynchronous
  token registration to its original account/server session. The additive
  mobile_push_devices table retains up to 20 encrypted devices per account and the
  legacy push_tokens row; revoke only the current session on device unsubscribe.
  Promote API and worker together with that migration. Shared background filters
  and preview privacy apply to native mobile and Web Push. Session DateTime fields
  are UTC timestamps without timezone: compare raw SQL against now() AT TIME ZONE
  'UTC', leaving timestamptz outbox fields unchanged. Verify with
  `node --import tsx scripts/verify-notification-devices-db.ts` through the queue.
  A native Android WebView build without push must say so; do not claim Expo,
  APNs/FCM or closed-app delivery without owned configuration and physical proof.
  Web update checks share the existing guarded tracker; they never deploy servers
  or reload through open settings, unsaved work or calls. Desktop uses the installed package's
  real updater policy; do not fabricate channel/automatic-install permissions.
  Account navigation groups all authorized sections directly. Keep language in General
  and theme, scale, fonts and chat colors in Appearance. Maintain the localized
  section summaries in `apps/web/src/pages/settings/section-description.ts`. Use the actual
  panel width at the current interface zoom for list/detail navigation. Back
  restores focus to the opener. General, Appearance, Micos and Profile jump to visible
  headings without replacing the form. Index translated field labels and
  aliases, never account data, secrets or draft values. Models remain
  reachable from Micos, approvals from Computer use and usage from Billing.
  Settings sections stay visible under headings, including advanced fields,
  notification filters, account access, voice services, MCP and version details.
  ExpandedSettings scopes the shared Disclosure presentation to settings and
  their portalled subpanels; do not globally change chat/tool disclosures.
  Preserve field state, save/leave guards and masked credentials. Skills and
  usage load on entering their section; search can reach every visible field.
  Updates use one compact channel/version/action group. Local Vite previews do
  not advertise Stable or a disabled release-check button. Packaged empty-feed
  installs retain their actual channel and may retry metadata. Compare returned
  web builds before claiming up-to-date; retain guards instead of forcing reloads.
  Do not mix animation demos/raw build details into ordinary update actions.
  Desktop update choices persist transactionally in update-preferences.json.
  The renderer shows both installPending and relaunchPending update requests;
  cancel the controller that owns the request and surface relaunchError for retry.
  Disabling automatic downloads checks metadata without fetching the installer.
  Idle restarts require both a fresh renderer acknowledgement and an idle native
  executor check, remain cancellable and never interrupt an update download.
  Normal update actions queue an idle restart. Settings can explicitly request
  Restart now while it waits. Recheck native work at installer commit and return
  to the waiting state if work arrived during installer preparation.
  The sidebar and update settings can accept a known update before its download
  finishes when Desktop advertises canQueueUpdate. Keep queued downloads cancellable
  and the chat usable. Micos refer app-update requests to the built-in updater,
  since replacing or quitting the host disconnects its active execution.
  Update settings name the installation or system installer before queuing it.
  Explicit plain restarts keep their intent even if the download becomes ready.
  Development/managed installations must not offer unsupported automatic updates.
  Qualify affected settings/security/model/voice/update tests and the isolated
  `playwright.settings.config.ts` flow. No live OAuth, paid run, payment, password
  change, account deletion, microphone permission or model download is a fixture.


- Mico task tabs bind immutable bot/thread/Space RPC clients, separate query caches
  and composer drafts. A draft tab has no thread: it keeps the main chat's client for
  reads only and its first send creates a fresh client for the new thread id. Reject snapshots for another thread; never derive task
  identity from mutable global location state. Cron, Test and event routines use
  the owned routine-thread resolver, preserving explicit targets and history.
  Delivery receipts freeze routine recipients and retain Run nonces after clearing
  chat; do not promise universal exactly-once execution for raw/legacy deliveries.
  Routine runs exclude screen tools at offering and execution. Preserve computer
  leases and private-call restrictions until those transports are scoped.
  Verify affected task/RPC, routine, webhook, push and native runtime tests;
  `node --import tsx --test scripts/verify-routine-isolation-db.ts` uses a fresh
  loopback PostgreSQL cluster, and `node scripts/verify-mico-tasks-ui.mjs` checks
  the real task component in a browser with synthetic RPCs. Run both in the shared
  scheduler. Native private-task push targets use the exact web fallback until
  native task rendering is qualified; never silently open the primary chat.

- Routine runs stay in their own conversation (specs/mico-routine-runs/spec.md). finalizeRun
  adds one system `routine_run` marker per run to the Mico's main chat (nonce
  `routine-run:<run>`; never for older main-chat/group targets). Reported, failed and paused
  markers mark it unread; a quiet run (NO_RESPONSE, nothing posted) never does, nor becomes
  the preview or moves the Mico. Markers never enter model history; the web folds consecutive
  markers from the same Mico and local day by routine or explicit shared issue
  prefix (e.g. ABC-123 · title) when they sit outside the "In the background" line, which counts
  its failed runs. Preserve unread boundaries, pauses and each run's own link. Chat date labels follow the reader's local calendar.
  testRun runs carry `routine-test:` and a person's
  Test/Run or chat mention is never quiet. `routine_report_failure` (≤500) is for routine runs
  only: the reply stays, the run fails with that reason, no retry. A scheduled run may use
  schedule_update only to pause its own routine (routines.pausedByRun*, never silent). Late
  wake-ups count missed times on the run (runs.missedRuns/missedReason). The conversation
  follows renames unless titleSource is user, a run reopens it, deleting the routine archives
  it with its history. Verify with verify-routine-isolation-db.ts and the routine tests above.
  `runIn` (thread default/chat; group is kept, never moved) is set by the editor switch and the
  schedule tools; moving back reuses the conversation found by key, never a second one.
- Email-reply, Gmail (Composio) and paid-Stripe presets are signed routines with fixed event types.
  Creating one returns a destination and still requires the owner to connect the
  source. Bind Composio V3 deliveries to the exact configured account, user and
  Gmail trigger and relay only message and thread identifiers. Check the actual
  provider delivery mode before reporting webhook delivery. Keep provider
  credentials in the relay's secret store and Email Routing delivery
  limited to metadata from the configured recipient. Keep the ordinary routine
  filtering, deduplication and unattended approval policy. Check the Agent
  schedule tests and `node --test infra/routine-event-relay/worker.test.mjs`.
- Signed webhook routines (specs/mico-automation phase 2): `/api/v1/routines/<id>/events` takes
  Standard Webhooks events (`v1,` HMAC-SHA256 of `id.timestamp.body`, `whsec_` secret, ±5 min),
  verified on the raw bytes before parsing; every refusal is the same 401. Secrets stay encrypted
  in `routine_webhook_secrets`, never in logs or prompts; a rotation keeps the previous one 24 h,
  Revoke or turning the webhook off ends both. `claimRoutineEvent` locks the routine: delivery-id
  digests dedupe for 7 days (runs keep their nonce, so never a second run), 60 events an hour then
  429, and type/filters/paused decide before any run (202, shown in the history). Send test event
  starts a `routine-test:event:` run, also while paused. The per-Mico Bearer route skips routines
  with their own secret; the UI issues per-Mico keys only for GitHub. Verify routine-events tests
  and `node --import tsx scripts/verify-routine-events-db.ts` (fresh loopback cluster).

- The Mico routine API (specs/mico-routine-api) requires `MYCELLIOS_MICO_ROUTINE_API_ENABLED=true`
  plus a key the owner issues in Settings → API keys with a `micos.routines` grant for that Mico (`mycr_` tokens issued before it keep working but are no longer issued). A Mico, a routine
  run or a script never mints, reads or widens it. The token reaches only routines it created (others
  answer 404), is capped by the owner's limits, expires, and revoking it or the kill switch pauses them.
  Every write attempt is audited and counts toward 60 an hour; an owner edit sets `ownerEditedAt`
  and ends the token's reach (409 `owner_modified`). Creation reuses `createScheduleFromTool`; command
  watches are always refused. Verify with `npx tsx scripts/verify-mico-routine-api-db.ts` (fresh
  loopback cluster).

- Scoped keys (specs/scoped-api-keys): the Agent owns `myck_` keys (table `mico_api_keys`) with fixed
  permissions `micos.message` and `micos.routines` for one Mico, max 10 per Mico; permissions cannot
  be widened after creation. The optional “Models and all my Micos” choice creates one new
  network `myc_live_` key from account Settings without requiring a Space selection. Its
  90-day authorization covers active Micos owned by the authenticated user across Spaces,
  including Micos created during that period. Verify current ownership and access on use.
  Keep older Space grants and models-only keys at their original scope. Match each local
  digest before checking the account service, preserve messaging pauses and separate receipts
  and routine ownership per Mico. Never store a raw account key in Agent grants. Revoke the
  group and pause its routines together from any Space of the same authenticated account.
  Match the original Space, owner and upstream key ID before touching any grants. Reconcile
  external revocations on account key refresh. Expired account grants do not count toward
  the per-Mico cap. The CLI accepts this key in MYCELLIOS_TOKEN or
  MYCELLIOS_TOKEN_FILE only for the official Agent URL. Legacy `mycs_`/`mycr_` tokens keep working in their own tables and can be listed and revoked
  from the same list. One `micoApiKeys` RPC group serves the list; both HTTP routes accept `myck_`
  next to the legacy prefixes. Verify with `npx tsx scripts/verify-mico-api-keys-db.ts`.

- Mico Scripts (specs/mico-automation phase 3) require
  `MYCELLIOS_MICO_SCRIPTS_ENABLED=true` plus owner opt-in per Mico. Keep token
  hashes and delivery receipts bound to the Mico, Space and owner. A token only
  reads and answers ordinary questions for its own deliveries. Retried deliveries
  reuse their receipt, and every accepted run keeps the unattended webhook policy.
  Leadflow decision cards use new private threads and fixed actions. Only a signed-in owner can decide. Never enqueue a model to interpret the choice or accept a script answer.
  New and named script threads must use native Mico side conversation keys (mico-task:<botId>:script:… and mico:<botId>) to avoid a local project binding. Keep new threads isolated and reuse named threads only within the same Mico and tenant.
  A terminal run exposes USD usage only when the ledger for that same Mico,
  owner, Space and run has a complete price. To attach a file, send its bytes to
  `POST /api/v1/micos/:botId/attachments` with its Content-Type, URI-encoded
  `X-Attachment-Name` and hex `X-Attachment-SHA256`. The message references the
  returned IDs in `attachmentIds` (at most four). Uploads have a separate hourly
  budget equal to the Mico's script request limit and do not start a run.
  IDs are scoped to the token, Mico, Space and owner. Files use the native
  attachment pipeline. Keep integration-specific URLs and download rules in callers.
  Verify with `node --import tsx scripts/verify-mico-script-credentials-db.ts`.

- Mico work delegation uses durable parent/child Tasks, expected results, dependency
  and resource reservations, and revisioned controls. Native command receipts belong
  to the admitted host/Mico and are observed with command_status; a lost observer or
  missing exit is never success or authorization to replay. Preserve native Windows
  Job ownership, consent, Stop, bounded budgets and exact run/fence teardown. Plans
  and continuation counters are fenced Task metadata, not new instructions.
  A work return that an update or lost PC connection cut off (isInterruptedRunError) never
  ends the request silently: reconcileWork queues one fresh task_return run (nonce
  work-recovery:<failed run>, wakeAt 30 s, 2 min, then 5 min, WORK_RECOVERY_MARKER note to
  check before acting), never a replay; only the failure that ends recovery alerts. A failed
  child's normalized reason (≤500) travels as data in the receipt and work_status.
  Reservations are per machine (workReservationsConflict, workMachines): host, browser
  and workspace: meet only on the same server/Team computer or home PC, site: is
  account-wide, and an unknown machine (or a homeless This PC Mico against any PC) stays
  conservative. A first turn parked for its away PC (waitingForDevice, never started)
  holds nothing in reconcileWork or delegated-work.ts; checkPcAway takes the reservation
  back under the work lock before it leaves the wait (admitParkedWorkRun) and a loser
  is cancelled unstarted and requeued, never replayed or re-parked
  (specs/mico-progress/spec.md, Reservations). Verify
  native-command-journal/recovery, work-continuation, work-resources, work-stop-reconciler,
  delegated-work, pc-away and API work-controls tests plus scripts/verify-resilient-work-db.ts
  through the shared scheduler. Keep production and existing user accounts out of these fixtures.

- Pi requests to Anthropic keep the system prompt's stable part cacheable across turns:
  `stable-system-cache.ts` (an onPayload hook after the automated-message relabel) moves the
  tagged blocks that change between turns (VOLATILE_SYSTEM_BLOCKS: teammate directory,
  memories, open scratchpad, referenced tickets and the `<routine_handoff>` the executor wraps)
  into a second system block with its own breakpoint, leaving `<tag/>` in place, within
  Anthropic's four breakpoints. New per-turn context in the instructions needs one of those
  tags, or it rewrites the whole cached prompt every turn. Verify stable-system-cache tests.

- Deploys roll back by image and keep the migrated schema, so every Prisma migration must
  leave the previous release working: expand first (new tables, nullable or defaulted
  columns, added enum labels), contract in a later release. Applied migrations are never
  edited, removed or backdated. CI runs `scripts/verify-migration-compat-db.ts` for any
  migration change: main's migrations, then the new ones, on a disposable PostgreSQL, refusing
  removed tables/columns/enum labels, type changes, columns made required and new required
  columns without a default (`packages/db/src/migration-compat.ts`). New CHECK, unique,
  exclusion or foreign key constraints, unique indexes, triggers, added/removed/rewritten
  row-level security policies and newly enabled or forced row security on existing tables,
  and data rewrites (UPDATE, DELETE, TRUNCATE, INSERT…SELECT) also need the contract marker:
  Nucleus takes a snapshot before applying a marked migration. A contract migration carries
  the line `-- mycellios-migration: contract` and ships only after the release that stopped
  using the object; it still cannot add a required column without a default.

- Mobile dependency updates must match the installed Expo SDK's
  `bundledNativeModules.json` and the proposed lockfile's peer requirements;
  an isolated Router major update is not an SDK migration. Mermaid's API route
  serves the library's browser bundle directly to native WebViews, so a package
  major must preserve the supported iOS/Safari floor as well as passing current
  Chromium tests. Keep the existing browser floor unless explicitly migrating it.

- Project browsing belongs beside any chat in the shared review workspace. Desktop
  uses an isolated, sandboxed native WebContentsView with its own ephemeral session
  and inspector preload; webpages receive no application bridge, account cookies or
  OS-tool credentials. Keep exact main-frame/owner/chat/Space admission, bounded
  native rectangles and generation-bound selections/captures. Native content hides
  below app dialogs/menus. Selection comments and captures become editable drafts,
  never implicit sends. The web fallback requires a cooperating, frameable page;
  do not strip framing/TLS protections or proxy arbitrary sites. Generic project
  folders and local-computer consent remain independent of the browser. Do not add
  a renderer-owned source path or command. Developer mode may open an isolated
  Mycellios Dev window through native admission from the current main chat;
  keep the original chat bound to its preserved source copy and do not copy
  normal account cookies or provider credentials into the development profile.
  Preview toolbars and comment actions must wrap at narrow widths and enlarged
  text sizes; do not hide selection instructions or the draft action to make them fit.
  Preserve any existing local source copies; code changes stay in their chosen
  project directory. Record qualification in specs/project-browser/spec.md and the
  canonical docs/STATUS_AND_EVIDENCE.md. For Windows installed acceptance, inspect
  the ordinary desktop profile: packaged tools can virtualize AppData, so their
  own successful filesystem reads do not prove the app can see the installation.

- Local computer access needs no up-front warning dialog on any platform, as the
  reference app does (behavior only): the owner signing in to Desktop on that PC
  grants it for that account/server scope, still remembered, revoked on sign-out,
  account change or the File menu, and never inherited by another account. Risky
  actions keep their in-chat approvals and OS permissions are asked on first use.
- Ordinary native project selection keeps that per-account grant and the configured
  server's owned Desktop relay (or the app-managed local instance). Keep OS bearer
  credentials native-only, revalidate sessions and bot ownership, expire disconnected
  grants and never replay uncertain commands. The outbound relay remains opt-in on
  API and worker. Never expose a host shell on the API server. Keep folder grants
  off HTTP/renderer-supplied paths, preserve dedicated-computer assignment and
  normal workspace boundaries. Shells retain OS-user permissions unless the owner's
  command sandbox (specs/agent-command-sandbox/spec.md, behind MYCELLIOS_COMMAND_SANDBOX,
  off by default) is on: sandbox-exec, bubblewrap or a Low-integrity token in the Job
  Object, writes only to the Mico's folder, granted folders and private temp/caches. Keep
  the original argv fingerprint, fail closed when a requested restriction cannot apply
  and refuse MSYS shells on Windows rather than running them unrestricted; Windows cannot
  block the network, so refuse network-denied commands there. password_search/password_use
  stay This PC, owner-turn and opt-in only, ask a native prompt per use and keep values on
  the PC as redacted env of journaled commands. Managed IA checks use only adapter metadata
  in those same authorized turns. On managed Windows, pin MIGRATION_OP_BINARY to the current
  profile's explicitly configured automation adapter under AppData/Local. Never infer
  the vendor directory from PATH or fall back to another executable. Keep name variants advisory.
  The default IA list may omit state. Reject explicit non-ACTIVE states and check
  all destination-scoped saved names before offering a new credential. Bitwarden unlocks only in Desktop's native
  prompt (session in main memory, at most 30 minutes, locked on the same events); 1Password gets
  guidance and its app URL, never typed credentials. Verify command-sandbox,
  desktop-command-sandbox (real escape tests), password-manager and password-manager-host tests.
  Reassert existing native relay bindings periodically with the same approved
  generation after API restarts; never replay commands. Long network outages
  abort uncertain operations and show disconnected, while authenticated recovery
  may reuse the grant. Account/session changes and explicit revocation still
  discard all bindings.
  Advertise native project controls independently of consent and network readiness;
  a failed identity probe must not hide the connection action. Authenticate and
  enforce the grant when requesting access or connecting, before any file/command work.
  Initial native admission prepares owned instructions before connecting and
  preserves the saved computer assignment. Explicit legacy assignments may move
  an idle Desktop team record while only its created greeting waits; preserve
  user control, execution IDs/leases and every other active-run refusal.
  A connected agent already receives a persistent native workspace automatically;
  do not require folder selection to enable shell/file tools. Existing projects can
  be addressed with the shell's cwd/native paths under the existing access policy.
  The optional picker changes the project file-tool mount; it is not onboarding.
  The Mico's Add folder action uses that native picker for ordinary directories.
  File tools name the workspace they searched (workspace-file-search.ts: server,
  PC workspace, selected project or group folder, never a native path) and return
  a missing file as a result, not a failure. The workspace API answers NOT_FOUND
  for a missing file and CONFLICT with DESKTOP_OFFLINE_ERROR for an offline PC.
  Spreadsheet edit requests (mico-behavior.ts) save and recheck the requested cells
  through an authorized connector, browser or workbook editor, keeping permission
  prompts and the existing format, formulas and unrelated content.
  An attached Git root with HEAD can create tasks through the existing development
  project API and worktree admission. Match the native attachment by server, owner,
  Space, Mico and project ID. Keep ordinary folder grants session-scoped and send
  only the project name and opaque ID as metadata. Verify LocalProject, host-computer,
  project-conversations-ipc and project-workspaces together.
  Browser Play/Stop uses the native project runner and portable `.mycellios/run.json`
  service profiles. Only first-time/invalid configuration is prepared by the chat's
  agent through an idempotent auxiliary `project_prepare` run, never a synthetic
  user message or a normal `threads.send`. Keep its narration out of transcript,
  live events, sidebar activity and later conversational steering. Status and
  bounded final details belong in the Browser's folded logs. Required user-input
  cards retain their normal approval flow. Stop cancels only this owned preparation
  by exact run ID as well as the native services; cancellation failures remain
  retryable. Initial status polling must not cancel a Play intent while native
  access/connection is still pending. Transient observation timeouts retain the
  pending intent and clear their stale error after recovery; Stop and access
  revocation still prevent automatic startup. Use anonymous Koffi Job structures
  across separately bundled host/runner modules to avoid process-global type
  collisions; verify independent real Windows process trees.
  Preserve startup refusals before aborting and killing owned children; cleanup
  exits must not replace the original error. An identity read may retry one
  TimeoutError, never commands or access refusals; revalidate the returned owner.
  Preserve the native host's workspace accessor
  when composing installed repairs; qualify the actual packaged host wrapper as
  well as source fixtures. Deploy the worker's trigger classification before enabling the new
  API creation procedure, then update clients; never fall back to a chat send on
  an older server. Keep the absolute project binding in the
  native machine-local profile, never in portable workspace exports. The manager
  owns process trees, readiness, logs and stop; a model turn does not own servers.
  Preserve loopback-only URLs, dependency validation, preparation cancellation and
  native account/Space/chat checks. Never stop unrelated listeners or open the
  system browser for a runner preview. Keep the toolbar usable at narrow widths.

- Source preview commands are npm run dev:local:backend and dev:local:web.
  Application behavior reuses AppBehavior's transactional native settings and OS
  startup/power ports. The shell owns explicit startup preferences; account
  computer consent must not overwrite them. Quick reconnection keeps only an
  already authorized live remote transport after the last window closes;
  explicit Quit stops it, and a second launch reopens the UI in the same process.
  Keep this distinct from hiding the full app in the background. Unavailable
  native controls are disabled on web; restoring the workspace works on both.
  Product measurement remains opt-in. New screen events use a random installation
  identifier unless consent is bound to the currently signed-in account. The
  server derives linked identity from the authenticated actor, strips request
  metadata before the fixed analytics event allowlist and pseudonymizes through
  the existing optional configured collector. Never send email, content or URLs.
  Verify AppBehavior, account-computer-background, App analytics, native settings
  UI and authenticated analytics route tests; physical OS acceptance is separate.
  External-link destination lives with conversation preferences. Reuse native
  settings.state/update and its existing isolated browser; keep pending saves
  navigation-blocking and never show a failed save as selected. Web exposes the
  system browser only and explains the Desktop-only integrated browser instead
  of offering an unsupported embedded or custom executable destination.
  Show agent steps is an expansion preference, never permission to hide a turn's
  available tool history. Legacy off values render folded steps; expanded opens
  them by default. Synchronize storage events across windows and retain choices
  in memory when persistence is blocked. Manual disclosure choices survive new
  steps; a changed default applies to live activity too. Only describe steps the
  runtime actually supplies; do not promise missing reasoning or memory diffs.
  UI language preferences distinguish system mode from the activated locale.
  First visits follow navigator.languages/navigator.language, choosing the first
  supported locale (English fallback). Keep explicit saved choices, and refresh
  on languagechange only in system mode; catalog fallback must not persist a
  detected language over system mode. Verify ui-locale and i18n-system tests.
  For an already running preview, use npm run dev:local:status: parallel, bounded,
  read-only probes check the Vite HMR client, React Refresh and API/worker readiness.
  This is service readiness, not browser interaction or release qualification.
  Visual-only iterations use the existing Vite/React hot reload; do not install,
  run turbo build/check, package Desktop or restart healthy services for them.
  Review the narrow diff and inspect the changed surface. If browser automation
  is unavailable, report that limitation rather than repeating the same timeout.
  Functional changes retain affected tests/types; publication retains its real
  build, provenance and health gates. Never label omitted checks as passed.
  They use the existing embedded PostgreSQL server, a separate local worker and
  Vite; the Browser profile waits for API/database readiness and a fresh worker
  heartbeat before starting the frontend. RAKAZO_PROJECT_LOCAL prevents dotenv
  loading; the launcher passes a minimal OS environment and explicit loopback
  settings, never inherited production databases, SSO, telemetry or model keys.
  Persist local data/keys only under ignored data/project-preview. Stop owns the
  complete foreground process tree and retains that data for the next Play.
  Migration snapshots include actual SQL and ignore only empty draft folders;
  nonempty malformed migrations fail. Local users register normally; do not add
  a login bypass or copy the stable app's sessions. Models/integrations require
  their own local configuration; fixture results do not prove live inference.

- Windows Desktop bundles the existing runtime with `apps/desktop/scripts/package-windows.mjs`
  and a pinned public MSI hash. Keep the per-user app ID and legacy userData path
  stable across branding changes. Contribution requires its own account grant;
  preserve existing runtime identities and the separate headless installer. Do not
  activate automatic unsigned updates or treat a same-profile install as clean-OS proof.

- First-party Mycellios sign-in uses the normal same-window OIDC redirect on web
  and Desktop. Windows and Linux use the standard native OS title bar, the same
  way the reference app does: the BrowserWindow keeps `frame: true` and does not set
  `titleBarStyle` or `titleBarOverlay`. Caption controls sit in that bar above
  the page. Do not install a host caption strip, a transparent overlay, or page
  padding and drag regions that reserve space for those controls.
  macOS uses `titleBarStyle: "hidden"` with the traffic lights over the page at
  MAC_WINDOW_BUTTON_INSET, inside the 72px macOS page rail and centred on the
  51px top row, as in the reference app; drag regions exist only on that platform. Each
  top row drags the window as a whole: mark only its controls no-drag, never a
  wrapper that spans the row. The legacy nativeWindowFrame
  capability means controls are host-owned; hide duplicate in-page controls only
  when the bridge advertises it. Older frameless builds retain their page controls.
  Sign-in proceeds without an intermediate login launcher or popup. Keep the persistent
  server-specific Electron session, state/PKCE and explicit retry after failure.
  Generic self-hosted SSO, model and MCP authorization retain their existing
  popup behavior. Managed integration connections use an ordinary external browser
  target; the original client confirms completion through the owned server request,
  without depending on a popup handle or shared browser cookies. Never broaden
  main-window navigation to arbitrary identity hosts.
  Normal Desktop startup opens Mycellios directly, including after unusable saved
  preferences. Connection failures show Retry/Close with server setup folded under
  Advanced; retry only the native-owned failed target, without configuration writes,
  server fallback, local stack activation or new project/contribution permissions.
  The recovery header must not duplicate Windows caption actions. Keep the
  native-owned connection failure detail folded under Advanced and refresh it
  after an unsuccessful retry without changing the target or account session.
  Preserve explicitly configured self-hosted installations and their owner checks.
  Owner-configured local Desktop UI previews retain the canonical HTTPS origin and
  its existing cookie partition. Serve only /agent frontend assets; forward API,
  RPC, OAuth and central login unchanged. Keep local bundles inside the profile,
  bind them to the installed native version and never copy session cookie values.

- Packaged Desktop E2E selects a window exposing the native bridge and waits for
  `rk:main:load-url-resolved` before navigating; startup storage probes are not the
  application window. Linux Electron automation explicitly enables
  `chromiumSandbox: true`. Distinguish container GUI/identity fixtures from a
  physical Linux GPU or a real-account sign-in.

- Desktop contribution repair resumes a kept identity on Windows and Apple Silicon
  macOS only (`install-runtime-macos.sh --resume` and the launchd resume), never on
  Linux and never as a new identity. A development build may borrow a pinned runtime
  through `MYCELLIOS_DEV_CONTRIBUTION_RESOURCES`: an installed Desktop's resources, or a
  bare PKG/MSI component descriptor run through this tree's own scripts; packaged
  builds ignore it. The power picker shows the requested level while `powerPending`
  and an error on `powerRejected`; presets come from `src/contracts/contribution-power.ts`.
  Setup and repair use at most one OS elevation prompt: fold every privileged step (MSI/PKG,
  legacy-runtime lift, service, firewall, GPU pack, descriptor) into the one elevated script.
  Stages reach the page through the optional `setup` status field from the content-free
  `<pairing file>.progress` (stage plus measured percent only; replaced by rename, never
  written through). Never show an estimated percent. Check contribution-runtime, contribution-power,
  SidebarContribution and root node-install-progress tests.
  A node whose snapshot carries the signed updater (`updates.capable`) updates through the
  owner's explicit "Automatic updates" consent (`contributionAutoUpdate`, account-wide, no
  command queued) instead of the package hop. Settings → Updates owns this consent and the
  one-time manual runtime update for older computers. An unreadable consent stays unknown.
  The sidebar shows the balance initially and folds the contribution controls without
  unmounting the contributor. Check contribution-account and ContributionUpdates.

- Linux x64 unified packaging uses `apps/desktop/scripts/package-linux.mjs` with a
  pinned headless runtime DEB. Stage executable copies of the runtime scripts
  in the output directory. The RPM source archive checks source file modes after
  packaging. Reuse the runtime service and identity; polkit elevation is
  only for explicit setup. The shared sidebar controls an account-owned native node
  through the linked SSO session. Pending commands are not confirmed contribution.
  Visible internal balances are Credits (CrÃ©ditos in Spanish), with 1 USD = 1 Credit on paid top-ups; Spore names the separate official token and Micos names the agents; retain historical ledger/API field names and never
  award a client-calculated balance for connection time.
  Web sidebar downloads target the Desktop product page, not a headless-runtime
  installer. Keep download and browser contribution links separate and preserve
  the active chat when opening either; hide the Desktop offer in the native app.
  SidebarFooter owns the download offer outside the scrolling roster, including
  in installed PWAs; contribution controls must not duplicate it.
  The mobile invitation also lives in SidebarFooter. Its dismissal is browser-local;
  the account menu can reopen the installation guide. Hide the invitation in an
  installed mobile PWA, while keeping the guide available. Describe Home Screen
  installation honestly as a web app, separate from native store/Desktop releases.
  Share only the server's Agent entry URL, never a chat URL or authorization data.
  Mobile settings show real owned sessions as phone cards. Reads/revocations are
  scoped to the live account and stale async results are discarded. Focus refreshes
  the list; bounded polling runs only while adding a phone. Preserve fresh-session
  confirmation and revoke by public session ID, never by exposing bearer tokens.
  A permanent link/QR opens the same server and still requires sign-in; it is not
  a single-use login credential. Block pairing/copy on loopback previews rather
  than silently sending a user to a different cloud server.
  Keep service configuration private. The elevated helper may publish only the
  non-secret node ID under the protected runtime install root; reading that ID
  never grants ownership or replaces enrollment. Linux descriptors must be root
  owned and not writable by group/other users.

- Execution logs are hidden until the signed-in user enables browser-local developer
  mode under General/Advanced. This display preference never changes server permissions.
  Label client-side log filtering as filtering loaded pages, not the complete history.
  On an older API without `runs.logs`, show explicitly limited recent activity from
  the authenticated space client; do not invent diagnostic fields or fall back on
  authentication failures. Keep prompts and tool payloads out of this view.

- An unset approval model follows the effective main model and its connection in
  the same account/Space scope. Preserve existing explicit approval choices and
  the server-side review policy. Settings > Models exposes chat models and
  providers, while Settings > Approvals owns the permission rules.

- Each Mico has a searchable model picker in the chat header. Account Settings
  > Models manages provider connections. Preserve saved account and Space model
  defaults and fallbacks. A specific choice updates only that Mico and can run
  with its own connection even if the account has no general model. The header
  opens the current connection in a provider toolbar (horizontal on narrow
  screens). All providers searches across connections. Preserve the
  Mycellios network, free and external ordering within its group. Keep
  model names readable at mobile widths. Mark the effective selection and let
  a Mico with an override return to the general model by clearing its override.
  Reselecting an inherited model keeps inheritance. Shared defaults and backups
  are edited in Settings > Models. Its automatic switch updates only the account
  automaticBackup default with the current revision. Keep individual overrides
  and paid permissions separate. Suggest an included model from a different
  connection when there is no backup, and save it only on explicit selection.
  If its primary slot is empty, chat may start on the first saved backup with
  an owned connection. Preserve the backup order and the existing funding checks.
  Pi's implicit reasoning default does not constrain the saved backups. Preserve
  explicit thinking preferences and image requirements, and check pi-runtime-fallback.
  An upstream concurrency refusal wrapped as a 503 authentication failure is transient.
  Show Pi's bounded retries as live activity in the current turn and preserve
  its existing checks for abandoned calls, settled tools and approved backups.
  For managed_pending_reconciliation, rest the affected model. Before any
  response or effect, allow included routes or one distinct managed Credit model
  explicitly authorized by the account pendingBackupDailyMicros limit. Recheck
  the payer at dispatch. Quote each managed call, atomically count its maximum
  against the shared UTC day and bind that ceiling to the coordinator request.
  Apply 20261218193000_pending_backup_budget and run verify-desktop-tool-credits-db.
  Carry pendingCharge across attempts and keep the notice. Never reissue the
  original paid request. Verify
  executor-turn-checkpoint (server-side failover), pi-runtime-fallback and
  retry-thread-run in API and web.
  Owned Micos inherit automatic switching from the account unless overridden.
  Try the ordered saved backups before other owned connections, and use the
  separate paid-backup setting for charges on unsaved routes. Pi and server failover
  both check the resolved cost. For a Mico override prefer the effective main model
  over a stale preference on its owned connection, without granting payment approval.
  After empty output exhausts length recovery, Pi may switch within the same call,
  preserving settled tool results. Check automatic-backups and pi-runtime-model-recovery.
  Retain the
  selected route for a resumed turn. Classify native subscription billing
  refusals before passing them to server failover so the raw diagnostic stays
  private. A provider usage reset belongs to the usage hold, even when the
  refusal says “usage limit” instead of “quota”.
  A provider-confirmed quota window records the exact route and backup connection
  on the source run. New owned turns revalidate the Mico preference, settings,
  payer and capabilities before using it. With no usable backup, server Pi may
  park the same task once through `wakeAt` with settled tool results and its saved
  budget. An approved messaging channel must retain the same owned identity.
  Keep ambiguous effects and dispatched Desktop turns out of timed replay.
  Verify provider-quota-wake, pi-runtime-fallback and executor-turn-checkpoint.
  Keep checkpoint and tool safety checks active, and preserve restrictions for
  shared, group and external conversations. Skipping a pending backup question
  closes the waiting turn without approving a model.
  Prefer vision-capable backups when the active model has screen tools.
  A text backup can continue without images and cannot advertise or execute screen tools.
  Keep the chat picker compact by connection and list all already authorized
  models directly, without a separate quick-list filter or catalog screen.
  Mycellios reads its live account catalog rather than saved enabled IDs; retain
  an absent saved selection as unavailable without silently replacing it. Exclude
  catalog services explicitly lacking tool support from Mico selection. Manage models
  opens the shared settings. Enable a newly selected compatible model with the owned
  connection before saving the Mico, preserving shared defaults and limits.
  Order live Mycellios network chat models before AntSeed and label both groups;
  keep the network group visible above AntSeed when it has no compatible chat
  capacity. Zero-priced managed routes (`mycellios/managed/*`) form their own
  neutral `Free` group, never an `AntSeed` heading: using them through the
  operator's route must not read as a user-configured AntSeed provider.
  Show an empty state only after successful discovery, and omit empty
  groups while searching or viewing a different provider.
  speech/transcription services and tool-less demos are not Mico chat capacity.
  A native provider whose connection already grants catalog access can select
  its models directly. Keep enabling a model separate from selecting it.
- Account AI models stores the Automatic switch in User.automaticModel separately
  from the ordered main role. Preserve saved choices across mode changes and
  keep Space and Mico overrides. Explicit account picks activate Custom in the
  same transaction. Connection setup and free onboarding preserve the mode.
  Automatic ranks included subscriptions by task using only the private Engine
  snapshot (MYCELLIOS_MODEL_RANKINGS_PATH), connection holds and recent failures.
  Never send chat data to a ranking service, guess a model alias, or change
  Credit permissions based on scores. In Automatic, OpenCode Go (a flat plan billed
  through a key) is also a subscription, behind sign-ins on a tie; OpenCode Zen and every
  other key stay metered. Backups go: subscriptions, then exact-zero Mycellios Free on the
  owned Mycellios connection, then up to three managed Credit models, only while
  pendingBackupDailyMicros allows backups (also with paid backups on). Each such call is
  quoted and reserved against that limit, including in-turn switches and later leases
  (modelExecution.cappedCredits). Metered keys are never used without saved paid consent.
  A routine or a chat turn waits for a usage reset only when no route answers.
  Automatic also covers the Claude Code and Codex sign-ins of a This PC Mico's own computer
  (`pc-session.ts`), only for its owner's private turns (not isolated, group, external,
  member, channel or built-in routine turns) and only when that PC confirms within 4 s that the
  CLI is signed in. They count as subscriptions: first among the backups (a Desktop-run turn has
  one spare start), and the main model when the account has no subscription of its own. The turn
  moves to them, or past them, only before any text, tool or effect; Pi's in-turn backups never
  receive them, and they are marked `pcSession` on the run. A usage or rate limit rests them like
  any route; a PC that is gone or signed out does not. Never read another person's device. Check
  automatic-ranking, automatic-backups, executor-turn-checkpoint,
  model-roles, mico-settings,
  ModelRoleSettings, ModelSettingsOverlay and chat-header-model tests.
- Provider forms manage connections and keys; model selection belongs to the role
  picker. Connecting a provider never changes a role. Discover compatible catalogs
  using the owned saved credential; enable a newly chosen model before saving its
  role, retaining endpoint, secrets, existing enabled models and runtime limits.
  Show stored keys using `hasKey` and a masked status, never a recovered secret or
  a fake input value. Catalog discovery must not reject legacy connection metadata
  as though it were an explicit role selection.
  Mycellios is the built-in account provider: show it before optional providers
  on first-party deployments, use its authenticated Credit-funded chat catalog,
  and keep its credential server-side. Reconnection reuses the owned connection,
  preserves explicit roles/limits, and never adjusts a balance. Only an unset
  account main model receives its available default during setup.
  Reusing an owned personal connection must not require a live SSO token; fresh
  linked-account SSO remains mandatory when provisioning a new connection key.
  Budget native chat after serializing tool/history envelopes. A saved output
  limit is a ceiling; fit each call within its configured context without
  dropping input, changing saved limits or affecting other providers.
  An unadmitted no_capacity response may retry once with a smaller per-call
  ceiling. Never replay accepted work, idempotent requests or billing failures.

- PWA manifests launch the app route inside their deployment base. Keep the
  existing manifest ID and scope stable when changing start URLs or branding;
  the first-party landing links to the same Agent manifest and icon assets.
  Version the icon URLs when refreshing branding so installed browsers detect it.

- Web and installed PWA updates share the server-verified client update tracker.
  Render the single prompt in the expanded sidebar, or beneath the chat header
  in the mobile layout so it leaves the composer free. Use the floating
  fallback where neither slot is mounted. Keep the same guarded update action and
  dismissal state; never manufacture a download percentage for web refreshes.
  Native download percentages come only from the Desktop bridge's observations.
  Manual reloads may restore already-persisted composer text. Keep guards for unsaved work
  before and after the version fetch; desktop retains its separate native installer prompt.
  Detect web-only releases from the served build on foreground/minute checks;
  Automatic and required upgrades still wait for unsent drafts. All upgrades keep the
  attachment, recording and call guards. Verify client-update, client-update-work and WebUpdates.
  Refreshing the client must never cancel or replay server tasks.
  `lib/release-notes.ts` and `ReleaseNotes.tsx` use published sections of
  `src/agent/CHANGELOG.md` through the shared changelog parser. Each release
  already gathers its notes from `changelog.d`. In Desktop, wait for the actual
  installed version and cap notes at the version of the loaded bundle. Keep
  first visits and rollbacks quiet, and persist pending notes until the user
  dismisses them. Open automatically in the ready main workspace when visible;
  defer for active calls, recording or visible dialogs. The old observed build
  and guarded update marker migrate profiles without guessing a previous version.

- For Desktop Dev with a real account, run `node scripts/desktop-production-dev.mjs <isolated-profile>`
  with a built Desktop main process. The isolated launcher uses Vite HMR on 127.0.0.1:5194
  under /agent/. Keep cookies, API, OAuth and Turnstile off Vite. UI edits in this checkout
  refresh live. Rebuild and restart for Electron main or preload changes. Verify dev-ui-request,
  renderer-assets and renderer-interception tests and a live CSS edit.

- The loopback production preview proxies the fixed authenticated Agent API; it
  never starts development workers against production data. Keep first-party
  client/callback validation, PKCE/state and secure cookie flags intact. Consumed
  or expired consent URLs restart login; direct OAuth approval responses and empty
  redirects must preserve the callback and session cookies. Qualify with
  `node --test scripts/production-preview*.test.mjs` and a real browser session.
  Device pairing for the local preview at http://localhost:5193 is opt-in via
  MYCELLIOS_DEV_PAIRING_ENABLED=true on the hosted production API. Enable only
  after deploying the hosted passkey login and the Agent approval page together.
  Keep WebAuthn on www.mycellios.com, require manual code entry and explicit
  approval after recent OIDC authentication, and never copy the approving session.
  Disable the flag to stop new pairings. Revoke existing Dev sessions separately.
  For email sign-in, request a code for an existing account only after explicit
  submission. Mount Turnstile on send, preserve the address on retry and never
  send automatically on retry. If the challenge cannot
  run locally, offer the official Mycellios site for issuance. Keep code entry
  available independently of the challenge. Never log codes or tokens.
  Set MYCELLIOS_PREVIEW_LOGIN_LOCALE to es or en to override the embedded
  browser language on the local sign-in form.
  Development previews opt in to local Vite asset routing for hot reload; keep
  credential headers stripped from UI requests and HMR bound to loopback. Never
  proxy arbitrary screen/computer WebSockets or start local production workers.

- Execution logs are owned, space-scoped metadata with bounded keyset pagination.
  Keep prompts, checkpoints, tool payloads and raw provider errors out of this API;
  return allowlisted failure codes and distinguish worker claims from actual attempts.

- Output-limit continuations share the existing three-recovery budget, preserve visible
  text and require progress. Keep call reservations/usage for every attempt and never replay
  completed tool effects. Respect saved output limits and retain partial text on failure.
- An empty advanced output limit selects automatic recovery; do not save a default as
  an explicit user ceiling. Keep learned tool-output budgets scoped to one run/model,
  bounded by context/provider/credit limits, without replaying completed effects.
- Coalesce event-driven thread/sidebar reads per subscription, retaining invalidations
  received while reading and disposing queues on navigation. A serial read timeout starts
  only when that read starts, not while it is waiting behind another read.
- Computer-use settings recheck server health and the reported environment before
  showing a configured state; unknown/test providers and failed refreshes never
  inherit a cached green status. Keep local-device access distinct from a Mico
  environment. Reading settings must not request consent or start/stop work.
- Billing stays visible when payments are disabled, with no payment RPCs in that
  state. Keep server connections separate from account subscriptions/model Credits;
  adding a saved server is not buying hosting. Reuse native server-switch guards,
  current billing owner permissions and the existing ledger/checkout controls.
  Never infer a commercial license, free-use restriction or hosting plan from an
  account access flag. Failed reads must not become empty or active paid plans.
- A running computer does not prove its screen is connected. Offer screen retry and
  confirmed recovery separately, preserving the recovery dialog during background refreshes.
  Web and Desktop wait for the proxied viewer to confirm the connection. Recheck access
  before automatically reloading a failed viewer once; keep the current control lease,
  stop on refusal and cancel the retry when the viewer closes or changes. If the
  authorized proxy remains unable to reach the computer, renew the screen through
  the supervisor to restore its route. Keep scoped browser retries on the same waiting run.
  The managed noVNC viewer and scoped tab confirm their first rendered frame before
  reporting connected. Give a visible viewer a separate first-picture deadline.
  If a managed VNC viewer times out waiting for that frame, retry at reduced quality
  for that Mico. Keep the hint in the URL fragment, outside the proxy request.
  A static desktop can legitimately go without further frame updates.
  Desktop-kind sessions retain run stop and handoff release. Without a live
  preview, offer a way back to chat and omit the screen controls.

- Keep transcript progress live: in classic style stream the reply as it arrives
  unless the user saved streaming off (natural holds the answer until complete).
  The timeline describes terminal steps and leaves commands and live output under
  Technical details. As in the reference app, a started
  turn without lease details reads as working, and a new turn's first 10 seconds of
  queue/start read as thinking (the row appears with the sent message); an expired
  lease, stopped live updates and longer waits keep their own labels. Folding
  details must never cancel, retry or restart a task.
  Keep the latest projected action visible, scoped to the active run and labelled
  as recorded activity rather than worker liveness. Finished tool cards stay behind
  the tool-activity preference.
- Protect multiline secret fragments during streaming as well as whole-output redaction;
  monitoring must scrub Windows profile paths with either slash direction and spaces.

- Answered ordinary questions collapse into the person's own reply bubble, on their
  side of the transcript (AnsweredQuestion, isPersonAnsweredAsk), with the original
  question available in a disclosure. If the composer reply already appears as
  its own message, the card renders only the question disclosure. Keep approval
  outcomes and saved credentials on their existing explicit status path, never
  expose secret answers.
- Docker computers state that they run on a server, not the person's device, and
  offer Desktop (This PC) or Chrome tab sharing for work on the person's own PC or
  browser (PERSON_DEVICE_BOUNDARY_INSTRUCTION); never ask for a password in chat.

- This development fork presents Mycellios Agent. Shared product names, API origins and asset
  paths live in `packages/contracts/src/product-brand.ts`; semantic colors live in
  `packages/ui-tokens/src/index.ts`. Web and Desktop use `webLightOverrides` for white
  surfaces and neutral gray navigation, and a deeper dark palette with its own chat canvas.
  Keep native appearance and custom chat color preferences independent. Generate its CSS with
  `npm run generate --workspace @mycellios/ui-tokens`. Preserve upstream license notices
  and internal storage/protocol identifiers when changing visible branding.
  Declare the startup Geist font in `apps/web/package.json`; ship its OFL notice
  under `apps/web/public/licenses/` rather than relying on a sibling clone cache.
  Agent headings, wordmarks, startup and hosted account forms share Geist through
  `apps/web/src/typography.css`; keep serif display overrides out of these surfaces.
  Hosted identity builds self-host font assets and require same-origin font CSP.
  App icons derive from `packages/ui-tokens/assets/mycellios-mark.svg` via
  `npm run export:brand --workspace @mycellios/ui-tokens`. Keep separate opaque maskable/iOS
  and transparent adaptive/notification outputs; Windows ICO includes small native frames.
- Preserve the separate contribution and paid-model ledgers; product naming does not merge or revalue them. Paid top-ups use the shared integer conversion in `credit-units.ts` (10 USD = 10 Credits). Mico/Micos names the user agents; Spore is the official token name, with existing launch gates unchanged.
  The Usage screen does not request or display trial Spore. The off-chain reward
  has no monetary value. Derive it from the
  account's canonical processed usage across Spaces, using the same token buckets
  as the usage report. Keep it separate from Credits, paid usage and blockchain
  balances. Verify reward thresholds, isolation and duplicate calls with the
  workspace PostgreSQL check.
- Credit refreshes are account-scoped, cancellable and serialized. A transient failure
  may retain the same owner's last verified amount only with a stale indicator; clear
  it on identity/permission changes or an authoritative null. Never persist client
  balances or turn an unavailable read into a zero. Keep retries bounded and dispose
  timers/requests when the owner changes or the component unmounts.
- Mycellios contribution credits and USD model credits retain their separate funding paths. Never relabel the
  existing USD ledger as MYC or mint contribution credits from client reports.
  Server-issued promotional Credits remain separately identified from earned contribution credits, including in the account schema and credit display. Never count promotional allocation as contributed work.
  See `docs/mycellios-agent.md` for integration and verification requirements.
- Web builds may use `APP_BASE_PATH=/agent/` (default `/`). Keep routing, auth callbacks,
  network endpoints, assets and PWA scope inside that namespace; never claim the host's
  root service-worker scope or replace the surrounding product routes. Hosted sign-out
  also clears and revokes the primary Mycellios session; standalone installs stay independent.
  Qualify the compiled deployment through `/agent/api/auth/get-session` and
  `/agent/rpc/`, including cookie and PWA scope; helper unit tests alone do not
  verify proxy rewriting or the browser's configured auth and router base paths.
  Linux desktop lifecycle and shared profile cleanup tests require Linux. On a
  Windows workstation, run them locally inside the built Linux container.
  The Kubernetes sandbox provider is excluded pending qualification on the
  production Node runtime; do not restore it as part of an unrelated release.
- Hosted frontend promotion may use an immutable UI directory in the existing
  read-only Nginx mount. Identify the served build and active front configuration,
  not only the web container image/dist mount. Preserve HTML-only asset rewriting,
  legacy asset fallback, forwarding/WebSocket headers and `/agent/` PWA scope.
  Adding location-level `proxy_set_header` requires restating inherited headers.
  Qualify the candidate through private loopback before graceful promotion; retain
  the previous configuration and immutable artifacts for rollback. Never replace
  API/worker/database services for a frontend-only terminology release.
- `apps/web/src/hosted-login` builds the first-party identity transition served by the
  surrounding site. Offer both sign-in and primary-account registration there;
  switching forms must retain the pending OAuth authorization and its PKCE flow.
  Confirmation-required registrations are not authenticated sessions.
  Public hosted registration requires Turnstile and email confirmation. Verify
  the identity service rejects missing, invalid and reused tokens before opening.
  The shared Turnstile mount exposes a retry for stalled, expired and unsupported
  challenges. A fresh successful challenge still gates submission. Verify
  `node --test tests/browser-turnstile.test.mjs` from the repository root.
  Apply `deploy/primary-account-public-signup.sql` to retire the identity invitation gate.
  Email-code access is opt-in through the coordinator. It remains the only registration
  method in this mode. Existing passkeys require the hosted authority's
  passkeys_enabled setting and native WebAuthn support, independently of Agent's
  local Better Auth credentials. Offer registration only after fresh email
  verification, before continuing OAuth. Both registration calls use that same
  session. Skipping or cancelling must never grant OAuth consent.
  Profile → Sign-in methods also enrolls hosted passkeys. Use the verified
  primary email and subject from the signed-in authority, never a linked address.
  The hosted OIDC proxy exposes OAuth and discovery only. Resolve the verified
  subject and email at its /oauth/userinfo endpoint. Keep the bearer on the issuer.
  Require Turnstile and a fresh code without creating a user or replacing the
  current session. Recheck the account before completing WebAuthn. Keep the
  challenge script and frame scoped to the hosted web policy. Check
  mycellios-identities, SignInMethodsSettings, passkey and content-security-policy tests.
  The fixed /oauth/consent?request_code=1 page
  only sends email codes. Keep verification, OAuth and consent in the original window.
  On hosted email-code sign-in, mount Turnstile only after an explicit send or
  resend. Editing the address cancels the pending request. Keep the single OTP
  field, automatic six-digit verification and the Micos' focus-only reactions.
  The visible Micos have near-black eyes and breathe, blink and glance sideways on
  every step, without a motion control. The node glances opposite to the other two.
  Any focused input suspends the glances; password and code focus also close the
  eyes and suspend the blink. Reduced motion stops everything.
  "Create account" and "Sign in" share this page. `lib/signup-intent.ts` remembers the
  choice in the tab's sessionStorage for ten minutes and changes only wording and offered methods.
  Check the standalone bundle with node scripts/verify-hosted-login-ui.mjs.
  Follow `specs/agent-integration-auth/email-code.md` for identity policy, mail
  templates and qualification before enabling it.
  Continue automatically only for deployment-
  configured client/callback pairs with openid/email/profile scopes. Unknown clients
  or broader scopes still require consent. Keep live client IDs outside Git and
  preserve server-side PKCE, nonce, subject identity and callback validation.
  The dashboard entry script is only a legacy fallback: remove it when the
  panel supplies its own Agent link, while preserving synchronized sign-out.
- Ask for a language once before mounting the interactive app, remembering the
  browser choice. Before a saved choice exists, use English regardless of
  browser language or build environment. Forward only supported locale values to model-facing greetings
  and new task prompts; never translate history by rewriting stored messages.
- Chrome side-panel appearance is local to the extension and independent of the
  Agent account preference. Accept live visual overrides only from the exact
  approved extension origin and the parent window. Keep the existing host
  permissions, signing IDs and normal web/Desktop appearance.
  The panel scope (`panel-scope.js`: all tabs by default, or this tab only) uses
  Chrome's native window/tab panel options and numeric tab IDs only; the saved
  choice is the persisted toolbar panel behavior. It grants no page access and
  adds no permission. Verify chrome-panel-scope tests.
- Chrome tab sharing follows specs/agent-chrome-tabs: `chrome_tabs` lists tabs and
  `chrome_snapshot` reads one page. Reading asks in the panel for every site the
  browser has not allowed (once/always/deny, armed after 500 ms; once removes the
  grant), refuses Mycellios, the Web Store and password managers before injecting,
  and hides secret/payment values. Offer `chrome_snapshot` only on the person's own
  provider or a contracted managed route (`chromePageRoute`), never on free or other
  AntSeed sellers, the contributor network or after a backup model takes over. It is off by default, needs the optional `tabs` permission and
  an open side panel, and connects one panel per profile through a Web Lock.
  Bridge routes accept only the exact extension origins plus
  `x-mycellios-extension: 1`, send no CORS grant and never send code. Offer the
  tool only to the owner's own turn whose message recorded the same sign-in session
  (`messages.browserSessionKey`); never to routines, channels, members, groups,
  tasks, webhooks, background or project work. Delivered work is never replayed.
  Check browser-tabs-relay tests and the executor chrome_tabs gating tests.
  Acting (`chrome_navigate`, `chrome_act`) needs the person's separate "Let Micos click
  and type" switch (the optional `downloads` permission; `capabilities.act`), the same
  model-route rule as reading and the approval mode (both tools are approval-required).
  The extension, never the server, asks in every mode before a password or code field,
  card details, a sign-in or authorization page, and keeping a download (`sensitive.js`;
  answers cannot be skipped by Never ask or Auto Review). Downloads are paused only while
  a Mico acts. A Mico navigates only new tabs or tabs it already works in; a tab it uses
  joins its named tab group and shows the overlay, which is cosmetic. It yields to the
  person's own input, stops at the first declined, stale or unconfirmed step and reports
  unconfirmed effects as such. Keep operations out of the poll loop so a question
  waiting for the person never lets the lease lapse. The same switch requests the optional
  `debugger` permission: real input (trusted clicks, insertText, key events) and
  `chrome_screenshot` (JPEG without the overlay, read rules, only results may exceed
  64 KiB); the guard ignores the Mico's own input while acting, tabs are detached when
  the work ends, and without the permission the synthetic path stays. Stop sharing and
  turning acting off answer open questions with "deny". Verify chrome-act, chrome-mico,
  browser-tabs-relay and executor-readonly-approval tests and
  `node scripts/verify-browser-extension-real.mjs` (real Chromium, local fixtures); neither
  qualifies a real Mico in a person's signed-in Chrome.
- X replies through the Chrome extension (specs/composio-x-extension-parity, phase 2) only read x.com pages
  the person has open: x.com/twitter.com stay optional site access granted from the panel strip, the service
  worker registers the X content script only while granted, and the script arms the reply button when the text
  mentions `@mycellios` and `POST /api/browser-x/status` says ready. It never clicks, types, posts or calls the X
  API. The outbox (`x-outbox.js`) keeps one stable id per reply (the server's `clientMessageId`) and retries
  30 s to 30 min; never-sent items expire after 7 days and possibly delivered ones 23 hours after that attempt.
  `POST /api/browser-x/send` follows the tab-bridge rules (exact extension origins, extension header, session
  cookie, no CORS, body cap), finds the person's X Mico by its `template:x-replies:` `spawnKey` (no migration)
  and starts one task conversation per id through `startTaskConversation`. Selectors live only in
  `x-selectors.js`. Check chrome-x, chrome-x-outbox, browser-x-relay and browser-x-agent tests.
- The deployment's own Composio account (`COMPOSIO_API_KEY` or the one saved in Integrations settings) no longer
  serves people (specs/composio-x-extension-parity, phase 3). `MYCELLIOS_SHARED_COMPOSIO_ENABLED` (API and worker)
  is off by default; `true` restores it. While off, `RetiredSharedComposioProvider` hides its catalog, refuses
  `connections.begin` for every toolkit before any row exists and refuses execution with `shared_composio_retired`
  (error `{ error, code }`), never calling the shared account except `revoke`. Never delete or rewrite rows for it:
  `connections.list` flags them `sharedRetired` and Integrations offers "Reconnect with your own Composio"
  (`composio-connect`). Keep the switch out of `.env.example`. Check shared-composio,
  connections-shared-composio, connections-shared-x and SharedComposioRetired tests.
- Appearance follows the system when no valid preference is saved and falls back to
  light when the system scheme is unavailable. Keep the pre-paint bootstrap, React,
  hosted sign-in and mobile aligned, and preserve explicit light or dark choices.
  The Android host selects the native light or night theme through resources so
  WebView receives the device scheme. Keep both schemes declared in the app HTML.
- The web fork uses neutral light and dark surfaces. Preserve semantic status colors.
  Marketplace, Tasks, Schedule and Usage inherit the same semantic surfaces
  as chat. Keep page-specific accents separate from the shared surfaces.
- Keep horizontal scrolling inside wide code/table blocks, never on the whole
  transcript. Bound message wrappers and reserve the hover-action gutter, including
  credential requests; verify the complete chat with mouse, touch and focused inputs.
- Chat credential requests share the bounded question-card width. Inputs may
  fill that card; action buttons keep their content width and wrap when needed.
- Settings forms must fit narrow viewports: keep provider columns stacked until the
  dialog has room for both, bound long form widths, wrap action labels and retain
  independent navigation/content scrolling. Check open and closed forms at mobile,
  tablet and desktop widths without changing credential or provider behavior.
- Integration catalogs use one column on narrow screens so app names and
  connection controls remain visible.
- Shared dialogs must use shrinkable grid tracks and reserve the close button's
  space when rendering a header. Keep long selector values inside the trigger;
  bound open menus to the available viewport and wrap the complete option label.
  Qualify narrow layouts with long names and keyboard selection, not just empty forms.
- Device General preferences persist in `mycellios.general.v1`; validate font/color
  values before applying CSS. Keep separate chat backgrounds for light and dark.
  Read startup restoration once; preserve explicit deep links and active RPC scopes.
  Native Settings use main-frame-only IPC, transactional profile writes and actual
  login/power APIs. A failed write must leave the saved switch unchanged. Keep
  battery wake disabled until AC wake is enabled; never prevent display sleep.
- Desktop dock and island windows are sandboxed, without the app preload. Publish
  only the owned account/Space roster, clear it on sign-out/scope exit, validate
  bounded PNG avatars and accept selections only from companion windows and the
  current roster. Result text is opt-in. Preserve click-through when auto-hidden.
  Dock size (75–150%), edge offset, active-app visibility and display selection
  are device-local. Missing displays fall back to the main window's screen. The
  drag handle and arrow keys persist position through the private write queue;
  failed writes retain confirmed preferences. Completed-result previews expire
  after eight seconds and never replay historical results on scope entry.
  Browser dock controls are an explicit unsaved preview, not an OS overlay.
  Companion updates change native placement, zoom and focusability only when
  their values differ. Follow the main window's display identity rather than
  each intermediate drag bound; qualify movement and display transitions with
  the companion tests without repositioning the main window.
  Restore the island reply input's focus during updates only when the native
  host reports that window focused. Windows can retain document.hasFocus() and
  activeElement after native blur; neither is sufficient without the host signal.
  On Windows, companions lose native focusability on blur and regain it through their
  private preload's trusted pointer gesture or an explicit island-open action.
  Background DOM replacement must never reactivate a companion window.
  Keep that dynamic activation gate Windows-only: Linux constructor focusability
  changes window-manager integration and cannot be reversed through setFocusable.
  Preserve normal dock focus behavior on Linux and macOS.
  Windows releases run `apps/desktop/scripts/verify-window-interaction.mjs` in
  an isolated profile, checking typing during companion updates and native position
  retention from normal and maximized windows. Its optional `--pointer` mode
  requires an interactive desktop; CI marks that gesture NOT RUN separately.
  Retain its qualification receipt and never call a native bounds test a real drag.
  Island scope filters are device-local and keyed by the full account/Space scope.
  New-scope defaults never overwrite explicit choices; switching that default in
  settings freezes known scopes first. Excluded scopes publish no question reads.
  Legacy preferences acquire safe defaults without losing size/behavior. Browser
  Island controls are an explicit unsaved preview, never an OS-overlay claim.
  Size sliders preview while dragging and commit on release/keyboard/blur, retaining
  confirmed values on write failures. Idle branding uses the Mycellios mark and
  clears on sign-out, including an empty roster.
  The detached collapsed island uses a 212 x 32 capsule at default scale, with
  avatar and state at opposite edges; keep names and question text in its expanded
  panel and accessible label. Rasterize the actual avatar body, excluding decorative
  rings, and embed only bounded same-origin sprite assets before SVG-to-PNG capture.
  The question island publishes only current ordinary pending asks while enabled;
  keep credentials and approval cards in the main chat. Re-read the owned thread
  before each answer, preserve the server answer fence, bind every IPC response to
  account/Space/prompt/nonce, and revoke pending actions on scope exit. Later only
  collapses the panel. Test companion questions, renderer and trusted native bridge.
- Device Voice preferences select automatic/local/provider/device dictation and
  local/provider/device spoken output. Explicit device playback wins over an installed
  Supertonic model and never uploads text; explicit local dictation fails closed if
  the selected model is unavailable. Parakeet shows automatic language detection
  without overwriting the saved provider hint. Windows x64 can explicitly select
  Cohere Transcribe 2 Nano and set its language. Its hash-pinned model and runtime
  download on request. Keep inference on authenticated loopback, with Vulkan
  preferred and a local CPU fallback for explicit Cohere. Automatic dictation
  chooses Cohere only after a packaged phrase is transcribed on Vulkan with the
  pinned assets. If the accelerated route fails, invalidate the qualification
  and try Parakeet. Selecting or downloading Cohere runs the device qualification.
  System-default recognition keeps the actual
  browser language region. Voice previews are scoped, cancellable and stop on
  engine/voice/speed changes. Native preparation blocks settings navigation. Model downloads require a user gesture. Optional screen-usage reporting
  is off until this device opts in; this does not disable security/error reporting.
- General settings retain upstream SettingsGroup/SettingsRow geometry: grouped
  rows with compact controls beside labels, wrapping on narrow screens. Keep
  password editing closed until requested rather than stretching the default form.
  The Appearance preview shares chat colors, logo and fonts with the app.
  Light and dark chat backgrounds remain independent.
- Keep the initial HTML and React startup fallback visible before language and
  session loading finish, using the shared semantic tokens. Measure reload latency
  against the compiled web preview; remote development-module loading is not a
  representative production measurement.
- The Mycellios messages-only adapter translates tool calls and correlated results;
  it translates native SSE text, reasoning and tool arguments incrementally.
  Only a validated terminal result with final usage and `[DONE]` completes a turn;
  truncated or interrupted tool calls must not execute. Legacy JSON responses stay
  buffered; do not fabricate incremental timing for them.
  Runtime schema paging preserves the full authorized tool catalog and original
  executors. Keep initial declarations compact and update them before the next
  turn. Page eager schemas when the prompt and output reserve leave too little
  space, retaining unresolved tools and the requested schema ahead of eager
  defaults. Changing only `agent.state.tools` leaves old transcript declarations.
  Refresh the executable snapshot before continuing a restored turn: the SDK's
  next-turn hook has not run when checkpointed schema controls are recovered.
  Restored turns must synchronize transcript tool deltas before continue(). Budget
  non-reasoning compatible chat against the same collapsed system/tool state the
  transport sends, preserving current instructions and correlated results.
  Keep authorized memory, user-clarification and page-browser schemas in the
  initial catalog. Schema paging never admits a tool the run cannot use.
  For managed Mycellios Muse, page optional schemas when they outnumber
  the search/load controls. Keep pending calls and explicit tools plus up to
  four recently loaded schemas within budget. Keep teammate names and IDs,
  deferring descriptions only when list_agents is available. Rebuild authorized
  context on every turn. WarmTurnContext keeps only section order digests for
  prefix reuse, never old prompt text as a substitute for current data.
  Only managed Muse receives a hash of the Pi
  conversation session for prefix reuse. Never include raw thread or bot IDs
  in the hint. Verify runtime-tool-catalog and mycellios-chat.
  A managed Vast chat may retry a confirmed HTTP 400
  managed_vast_catalog_unavailable refusal with the original request key
  and budget. Keep generic model errors and uncertain payments out of this path.
- Micos created in Desktop default to This PC (`dedicated`), each in its own
  native folder, as the reference app's agents work on the owner's computer (behavior
  reference only); local-access consent is still requested before binding.
  Elsewhere, new ordinary Micos use `isolated` server computers with distinct account/Space/
  Mico home keys. Keep Team sharing and explicit This PC (`dedicated`) unchanged,
  including the installed-account first-run route. Creation allocates stopped
  metadata only, under existing quotas. Never move existing assignments by default.
  Derive the internal isolation pin from the owned Computer; reconnecting Desktop
  cannot redirect an isolated workspace. Reuse private leases, fencing, approvals,
  takeover and recovery. A local project requires a supported explicit computer
  selection, never an implicit PC fallback. Qualify isolated creation/routing with
  scripts/verify-workspace-sync-db.ts and the actual controls/overlay with
  scripts/verify-isolated-computer-ui.mjs; fake screen/provider results do not
  qualify a real container, operating system or multi-host execution.
- An unavailable sandbox is an explicit `none` computer status, with screen,
  terminal and update access disabled. Keep text chat and thread snapshots usable
  without pretending that a computer was provisioned.
  Remove computer-dependent model tools when the provider is `none`, retaining
  connected-app and text tools. Never claim a persistent workspace in that mode.
- Answer explanations and recommendations before suggesting work. Reserve
  `ask_user` for essential missing information, not a menu replacing the answer.
- In the Mycellios-only browser deployment, login and registration enter the
  configured first-party identity flow automatically. Keep explicit retries after
  cancellation/failure and require a user gesture for desktop OAuth popups.
- Mycellios SSO reuses the configured OIDC provider. Authenticated bootstrap/me
  and provider-directory setup resolves only the current user's linked issuer, creates an owned native
  key server-side and requires contribution funding. Never return OAuth tokens
  or model keys to the browser, or select identity by email alone. Operator model
  defaults set the initial limits; saved connection settings remain authoritative.
  Setup has a bounded sixty-second overall deadline for public authority round trips;
  keep individual service limits, cancellation and unused-key revocation intact.
  Mycellios stays pinned in the model picker without a saved key. Automatic setup
  chooses its available default only for an unset account main role; retain personal
  providers and explicit Mico/Space choices. Outages leave a read-only unavailable
  state and explicit retry. Reject deletion, renaming or replacing its account
  key/endpoint through generic provider RPCs; legacy bulk disconnect preserves it.
- Native account-service failures return an unavailable response without exposing
  diagnostics or switching funding sources. Preserve revocation of unused keys.
- Browser saved-login fills must check the current origin and focused input type
  together. Passwords belong only in password fields; partial fills are cleared.
- Page tools on Docker computers follow phase 1 of specs/agent-browser-tools/spec.md at the
  repository root: browser_act press, scroll, hover, wait (15 s a step, shared by one call's
  waits) and dialog; browser_navigate returns the first snapshot; browser_snapshot `from` reads
  later parts with the same refs. Send these only after the helper's `capabilities` lists them;
  on an older image or supervisor the steps before the first unsupported one run and the result
  says it, never a replay. A dialog that a navigate or act opens ends that step and a keeper
  process holds it for the conversation's next call (10 minutes, outside the display lock), which
  answers it with a dialog step first; other calls on that tab are refused, and dialogs nobody
  holds stay for a person. Dialog messages are untrusted page text. Verify test_page_browser.py,
  browser-tools, computer-browser and page-browser-route tests and the page-browser e2e;
  activation needs a new computer image and supervisor.
- Stream recovery is bounded and never executes truncated tool calls. Preserve
  partial replies with redaction and attribute every retry's usage separately.
- Optional authenticated-device session duration belongs to the API composition
  root and keeps bounded rolling renewal. Preserve expiry, sign-out, revocation
  and fresh-authentication requirements; never make OAuth access tokens permanent.
  Hosted deployments may set `AUTH_SESSION_DURATION_SECONDS` from one to ninety
  days; leaving it unset preserves the existing default. Keep the Compose pass-through
  and environment validation tests aligned with this setting.
- The runtime owns context admission for compatible requests without active
  thinking, including reasoning-capable models. Use the raw SDK stream after
  admission so its simple wrapper cannot subtract a second fixed 4096-token
  margin. Preserve assistant roles in restored history, with zero new usage for
  historical messages. Check the real SDK boundary with `pi-catalog-offline`
  and the small-window, thinking-off cases in `pi-compaction-offline`.
- Before any provider request or credit reservation, non-reasoning context
  admission may lower that call's output ceiling to retain required input. Keep
  a bounded usable output floor and charge against the same limit actually sent.
  Saved limits and tool permissions stay authoritative. Verify `model-context`
  and `pi-usage` tests when changing that boundary.
- Direct Groq GPT-OSS runs use the published free-tier TPM as a conservative
  per-request ceiling when the key's tier is unknown. Apply it before compaction
  and admission, including Desktop's account transport; preserve smaller saved
  limits. A verified lower 413 ceiling stays local to the current run.
- In-run history compaction uses the effective transport/model budget before main
  admission. Summarize only historical data with the same owned connection, no
  tools, bounded chunks/calls/time and separately attributed compaction usage.
  Plan summaries with the same bounded reply headroom as admission. Skip
  summarization when the current message and required instructions leave no
  room for a useful summary. Verify context-compaction and pi-compaction-offline.
  Active summaries may exceed the connection timeout; retain the independent
  provider idle watchdog and caller cancellation under the summary deadline.
  One empty-summary recovery may halve that chunk on the same owned connection;
  count both attempts, keep the remaining suffix and never rerun tool effects.
  Keep the summarization task outside the untrusted transcript and reserve its
  tokens. Preserve later corrections, negations and deferred decisions explicitly;
  a nonempty summary alone does not establish faithful recall.
  Carry available message IDs and chronology into summary inputs so a later
  recollection cannot silently replace contradictory original evidence.
  Preserve current input, steering, images, completed tool effects and checkpoint
  suffixes. A provider input-overflow rejection permits one model-only recovery
  before visible output; never restart tools or silently change models to recover.
  Use the current attempt's output ceiling for local admission. Context rejection
  logs distinguish local admission from provider overflow and contain only model,
  run and sizing metadata.
- Show URL and key before model selection in compatible provider setup. Keep
  AntSeed tuning under an optional disclosure. Its settings must reject the
  first-party gateway before probing or saving a user connection.
  A new AntSeed connection in the local app may start with the editable
  local gateway address on port 8379. Set `MYCELLIOS_ANTSEED_GATEWAY_URL` in
  the Agent API's Nucleus member environment only for an approved HTTPS
  gateway reachable from Agent and issuing the intended users' AntSeed keys.
  An unset or rejected value leaves new hosted connections unconfigured.
  AntSeed discovery uses the authenticated catalog's advertised text-model
  capabilities for new selections. Keep saved model settings, default missing
  metadata conservatively, and do not apply image-generation entries as chat.
  Gateway headers remain optional overrides, with Bearer authentication supplied
  by the connection. Verify the gateway RPC and ModelSettingsOverlay tests.
- AntSeed uses provider ID `antseed` with the shared configurable compatible
  transport. Keep its gateway key, enabled models and billing independent from
  Mycellios. Use `isOpenAiCompatibleProvider` for text connection/runtime checks;
  account balances resolve an owned Mycellios endpoint across connections,
  never the newest arbitrary compatible connection or the current main model.
  voice retains its own provider contract. Gateways are user-configured, not a
  hardcoded public endpoint. Preserve HTTPS, SSRF and endpoint-bound secret guards.
  The first-party `/agent/` same-origin gateway belongs to the Mycellios account
  route only. The AntSeed provider never presets it: its form asks for the user's
  own gateway URL and key, so an AntSeed key is never sent to Mycellios and a
  rejected key is never hidden behind a wrong endpoint.
  First-party onboarding starts with the signed-in Mycellios account and owned
  contribution credits; AntSeed remains an explicit alternative requiring the user's
  own key. Never fall back to another payer or provider when native credit access fails.
  New accounts enter their default team's chat after any required signup survey,
  without waiting for model discovery. Keep terms, voluntary analytics and import
  available. Reads of me, bootstrap and credentials must not provision connections.
  Auto-connect only during a pending first signup in this tab, scoped to the
  account, Space and default team. Clear on any observed connection, including
  from another device, or on opening Settings. The roster
  alone never opts an existing account into free providers. A lone first
  Mico may be an import. Offer manual setup in chat and never gate re-entry
  on a model. Without a signup survey, keep preferences and import in chat.
  "Did this help you?" (`task-feedback.ts`, `TaskFeedbackPrompt.tsx`) asks accounts under 30 days old in
  billing deployments, only after a person's own turn finishes while they watch: until a yes, at most
  once a day and three times, never in a Space someone else owns. Store the answer and ids, never text.
  Scope models.connectFreeMycellios retries to the account, Space and lead.
  Check exact-zero external mycellios/managed/free on the server before key
  creation and with the owned key. Never substitute a paid route or another provider.
  Keep drafts editable without automatic sends. Resume bots.welcome after effective
  model setup and keep subscriptions in Settings. The team builder remains at /onboarding/team?builder=1.
  In a direct Pi chat without a model or after a failed Free turn, offer Desktop
  setup above the composer. Inspect only on click and suspend Free retries.
  Reuse a measured fast installation when available. On weak hardware or without
  a fast standard recommendation, prefer Desktop's concrete Magnitude Auto choice.
  Install at most one model and require it installed, loaded and measured with an
  acceptable fit. Recheck the Magnitude Auto choice before binding. Recheck the
  account, Space and active Mico, bind this PC without moving a remote Mico, then
  save only its device override. Keep native consent and never replay a draft.
  Check device-model-selection and the Desktop fixture in verify-onboarding-team-ui.
  Check free-setup, composer, mycellios-account-router, mycellios-sso-connection,
  model setup gate and bot intro run tests.
  Explicit role/audience/start choices create bounded templates without model calls.
  Verify with scripts/verify-onboarding-team-ui.mjs.
  Preserve configured providers and Space-scoped spawn keys on retries; setup
  profiles use bots.createProfile so creation never starts automatic inference
  and older servers fail before creating a profile. Keep the
  single-Mico, native-provider and import paths. Verify team catalog/creation/UI
  tests and the isolated onboarding browser fixture without live accounts or spend.
  Alternative key-based onboarding discovers models before the user confirms one.
  Keep endpoints and capability limits in advanced setup; preserve key ownership and
  endpoint-bound credentials. The owned local preview uses the public HTTPS gateway,
  never an operator's shared key.
  Treat exhausted provider free allowances separately from transient rate limiting;
  do not silently switch an account to paid routing.
- Catalog API-key connections run a bounded tool-capable model check before saving;
  lasting account refusals reject the connection, while transient failures remain retryable.
  Preserve the separate native-credit and compatible-provider setup paths.
  Routine account failures back off only the user's own refused connection, never
  an operator outage; a successful run restores cadence. Keep its schema change additive.
- Mycellios chat discovery uses the owned canonical `/models` catalog. When external
  metadata expires, wait once on the owned `/managed/catalog` read and reread
  canonical admission under one deadline. Do not expose expired prices as available,
  admit raw inventory, start inference or switch payers while refreshing.
- Compatible model settings show the full catalog in the searchable model picker.
  Keep connection, keys, limits and additional-model management in one advanced
  section without nested configuration disclosures. Searching and the enabled-only
  view must not change saved selections, endpoints or key ownership. Preserve
  manual model IDs and the active model's protected enabled state.
- Usage settings show full authorized history per agent, aggregating raw model
  calls once. Keep token and money subtotals explicit when records are incomplete.
  Per-response cost visibility is an opt-in remembered browser preference; preserve
  receipt reconciliation and never label pending or unpriced calls as free.
- Native packages use separate Mycellios application identities. Do not restore
  upstream Expo ownership or update feeds. Desktop updates remain opt-in through
  `MYCELLIOS_AGENT_UPDATES_ENABLED=1` only after configuring and qualifying an owned
  signed feed; mobile updates and push need an owned Expo project before release.
- Task cost summaries sum all attributed model calls and descendants once. Keep
  confirmed charges, estimates, pending settlement and missing costs distinct.
  AntSeed uses opaque per-call attribution and that key's scoped receipts; never
  infer one task's cost from shared wallet deltas or advertise unknown cost as zero.
  Inference totals exclude chain gas and external tool services.
- Contribution balance lookup uses the user's owned canonical Mycellios connection
  independently from the selected chat provider. Keep user/space credential and
  secret ownership checks; another provider's key must never reach Mycellios.
- Offline Vitest runs disable Vite environment-file loading. Supply fixture
  configuration explicitly; never make tests depend on a maintainer's `.env`.
  Keep the production Lingui catalog loader in Vitest: related-test discovery
  traverses lazy PO imports. Verify catalog-asset-loader.test.ts when changing it.
  Linux lifecycle and publishing fixtures require Bash, Python 3, jq and procps
  (including the external `kill` command). Installer smoke fixtures also require
  curl, OpenSSL and the Docker CLI.
  Image credential checks inspect saved layers with Python 3 and never start
  the application. Keep the archive-policy fixtures passing, reject unsupported
  encodings, and retain the third-party `node_modules` exclusion. The check also
  rejects secrets deleted by later layers because they remain recoverable.
- Inline dictation uses the platform's interim speech results when available,
  falling back to the configured recorder when the browser cannot stream.
  Keep calls and note recording on their configured transcription paths and
  fence capture by composer scope. Wait for onReady before starting the composer
  timer or enabling Stop. Keep Discard available during microphone setup.
  A permission denial needs a new user action. Discard incomplete dictation on capture failure.
  Inline dictation appends to the editable
  draft. A voice note attaches playable audio through the existing upload
  path. Both require Send. Inline composer capture continues when the window is
  hidden, subject to the recorder's existing duration and device limits.
  Verify dictation, composer, voice.spec.ts and call-session tests as applicable.
  Composer dictation is independent of the deployment's phone-call capability;
  disabling calls must not hide or disable the microphone in text chats.
  Desktop reports already installed voice models as ready after verifying the
  pinned files on disk. A status check must not download files. Keep confirming
  the transcription and sending the draft as separate actions in the composer.

- This is a public repository: assume all tracked content and diffs are public. Never commit secrets, `.env` files, private URLs, personal/customer data, or real production data; use fake placeholders. Review `git status` and the staged diff before committing, and never force-add ignored files. If private data appears, stop and alert the maintainer.
- Mycellios is one product across web, Electron desktop, and Expo mobile; Electron hosts the web UI. Put shared behavior, contracts, API logic, and reusable UI in packages. Keep only genuinely native navigation, storage, permissions, and interactions platform-specific. Core workflows must cover every applicable surface or degrade safely for an explicit reason.
- No hosted vendor is required to run the core product. Keep LLMs, sandboxes, memory, voice, integrations, and future external services optional and behind provider-neutral interfaces. Vendor SDKs, configuration, and translation belong only in adapters and composition roots. New providers must reuse shared contracts and deterministic offline conformance tests.
- Keep UI and copy minimal. Show advanced capability progressively and only when it becomes relevant; do not add explainer text that repeats the interface. Frontends express intent and render state; the backend owns orchestration, authorization, validation, retries, recovery, and provider translation. Give controls concise accessible names when needed.
- User-clicked chat links in web, PWA and Desktop open directly without a confirmation
  dialog. Preserve URL sanitization and native browser gestures, with noopener/noreferrer
  for new tabs; this does not grant tools permission to navigate or act autonomously.
- Treat every visible word as UI. Start UX work by asking what can be removed, and prefer progressive disclosure over persistent explanation or status chrome. If a PR adds user-facing copy, its description must quote the copy, explain why it is necessary, and say why removing it or revealing it only when relevant would not work.
- Configure compatible providers and models through shared connection settings and standard protocol capabilities; never add provider- or model-specific environment variables when the generic connection can express the behavior.
- Use top-level `import type`, never inline type imports. Reserve dynamic `import()` for necessary deferred loading.
- Keep code simple: reuse existing primitives and one source of truth, remove duplication and unused flexibility, and avoid speculative abstractions. Add an interface when it protects a real external or platform boundary, not for its own sake.
- Agent API HTTP spans preserve the request trace and span IDs. The Jarvis release image build uses the `JARVIS_AGENT_OTLP_ENDPOINT` repository variable for the hosted API. Self-hosted APIs opt in through the standard OTLP endpoint variables. Export registered route templates and status with the existing request ID for log and Sentry correlation. Keep the collector private and keep request payloads and raw URLs out of spans.
- Production deploys run the previous and new API side by side for a few seconds after migrations apply, so every migration must keep working with the previous release's code: add tables and columns first, and drop or rename only in a later deploy once nothing reads them.
- The API and worker refuse to start when the runtime login cannot see a table or column their Prisma client uses (`assertDatabaseSchemaCurrent`), so a release whose migrations were not applied fails its health check and rolls back instead of serving 500s. Deploys apply `npm run db:deploy` as the owner before starting the new image; never skip or weaken the check to get a release through. Verify schema-compatibility tests and the row-security PostgreSQL test.
- Treat auth, secret handling, sandbox boundaries, host commands, and integrations as security-sensitive. Keep tests deterministic and offline by default.
- Judge natural-language meaning and factual claims with an LLM and an explicit, versioned rubric calibrated against reviewed examples; do not grade free-form prose with keyword lists, regexes, or exact wording. Keep deterministic assertions for observable effects and structured output contracts. Keep judge calls opt-in and provider-neutral, report their cost separately, and treat judge errors as unqualified results rather than passes.
- The desktop Playwright suite (`npm run test:e2e --workspace @mycellios/desktop`) opens real Electron windows and steals focus on macOS. Do not run it on a maintainer's machine as routine verification; run the unit tests locally and let CI's virtual-display job run the e2e on push.
- After creating a pull request, stay with it until CI and automated review bots have finished; passing checks alone do not mean the review is complete. Follow `.agents/skills/pr-watch/SKILL.md`: run its `pr-digest --watch` helper as a single backgrounded call that blocks until a new review comment or check failure arrives or the checks on the current head commit are terminal, then act on the verdict it prints and watch again. Do not poll in the foreground on a timer, which mostly buys repeated snapshots of an unchanged PR and dies at the tool timeout. Address every actionable issue, push the fixes, and repeat until no actionable feedback remains. Do not merge while review bots are still pending or review issues remain unresolved.
- PR descriptions say why the change exists, what changed, and how it was tested. Write Why as the product reason (what was wrong and what this changes); never "Elie wants" or a third-person briefing of a named person; the maintainer is the author.
- Commit messages, PR descriptions, issues, and review replies are public too. Describe test results in words instead of pasting tool output. Never include business metrics such as analytics, traffic, click-through, conversion, signup, revenue, or star-growth numbers; give the product reason in words, even when data motivated the change. Never include anything that identifies a person, machine, or account: local paths, usernames, hostnames, signing identities, legal entity names, Apple Team IDs, API key IDs, issuer or tenant IDs, account emails, or the accounts, machines, and files that secret values came from. Naming the secrets a workflow reads is fine; use placeholders when a value must be shown.
- For UI changes, link the CI E2E screenshot that shows the change on the PR; add the web test that opens that screen if it is missing. For native-only mobile UI that CI cannot capture, say so in the PR instead of linking an unrelated web screenshot.
- UI system. Colors live in `@mycellios/ui-tokens` as semantic tokens (background, card, muted, border, primary, destructive, ...) with one TypeScript source that generates `tokens.css`; never hardcode a product hex or use `[var(--â€¦)]` arbitrary values. Web and Electron use shadcn/ui on Base UI, vendored into `packages/ui-web` via `npm exec -- shadcn add` from the official registry only (third-party registries are a supply-chain risk); reuse those components before writing chrome by hand, and reuse `apps/web/src/components/ai/` for AI moments (loading, shimmer, success). The app is monochrome: primary is ink, status colors are destructive/success/warning, bots carry the only identity color. Mobile is native-first: Expo Router, Expo UI, native sheets, menus, alerts and pickers wherever one exists; custom surfaces (thread, composer, avatars, cards) use plain StyleSheet with the shared tokens through `apps/mobile/lib/appearance`, and system chrome stays PlatformColor via `lib/native`. Mobile may diverge from web when the native pattern is better.
- On mobile, use built-in native iOS controls (@expo/ui SwiftUI and Liquid Glass, native header items, context menus, alerts, pickers, and switches) wherever possible instead of custom React Native pills or buttons.

- This Agent is now maintained inside Mycellios/mycellios under src/agent. The
  parent repository's npm-only rule supersedes upstream pnpm command examples.
  See specs/agent-integration/spec.md at the repository root for pending gates.
  Keep this workspace's package-lock.json and install its own dependencies with
  npm; never junction node_modules to a sibling checkout. First-party packages
  must resolve to this checkout. Run frontend commands in apps/web (or with
  --workspace @mycellios/web) so Lingui finds its configuration. Do not validate or
  launch while another install is replacing this checkout's dependencies.
  Compose application, supervisor and updater images use the canonical repository
  as their build context so shared native contracts remain available. They install
  with npm; only the updater image receives the Docker CLI. Agent quality is checked
  separately by the root .github/workflows/agent-quality.yml workflow.


- Execution health distinguishes worker lease renewal from actual output. Never cancel
  a run merely because it is long or silent. Settle permanent preflight failures through
  fenced run finalization so missing configuration cannot retry indefinitely.

- Explain technical settings through the shared InfoTooltip and SettingsRow/SettingsLabel
  helpers. Keep help buttons outside field labels so opening help cannot toggle or
  change a setting; preserve translated labels and keyboard/touch access.

- The review workspace is independent of computer providers. Keep local files and
  unsent review notes browser-local and scoped to the active chat/Space. Comments
  become editable composer drafts, never implicit sends. HTML previews retain opaque
  sandboxing; live page selection accepts only bound-frame/origin/session messages.
  The web iframe fallback requires a cooperating page for cross-origin element
  selection. Desktop uses its isolated native inspector instead. Never proxy
  arbitrary sites or disable their framing restrictions to imitate a desktop browser.
  On mobile web and PWA, the chat opens the same review workspace full width.
  Keep the conversation mounted, put browser navigation in the bottom toolbar,
  and hide address, tabs and review tools until requested. The web history covers
  addresses opened from the toolbar. Desktop uses native page history.

- Native Desktop admission binds the owned computer before sending a turn. Generic
  project workflow is added using expectedInstructions conflict checks, retaining
  owner instructions. PROJECT.md in each private workspace stores verified local
  or SSH/live destinations and runbooks, never credentials. Projects are optional.
  Verify native-computer-execution.test.ts and native-computer-workspace.test.ts.
  In interactive Mac runs, guide requested local previews through the default
  browser after checking the loopback URL. Keep web work in its project or Mico
  workspace and give the path to the user. Verify executor-lazy-computer.test.ts.

- Running-chat status shows the current step and elapsed time. Its line names the
  step concretely from the tool name (lib/run-activity-label.ts): a teammate from
  its delivered receipt or a connector's name at most, never a command, path,
  query, URL or message text, and no playful phrases. After 2 quiet minutes it adds
  the last activity time; a quiet run names its last step. Natural style keeps the
  latest finished note (latestTurnNote) under the folded status. The timeline
  shows a short label for terminal steps and keeps command input and live output
  under Technical details. Mark errors or waits in the timeline. Leave worker timestamps and empty
  metadata out of the chat. On narrow screens, keep a single activity row and open
  the timeline in a sheet on demand. Preserve actionable blocked/waiting states
  and keep observation independent from cancellation/retry. Verify
  RunActivityStatus.test.tsx and the mobile activity sheet case in
  tool-activity.spec.ts.
- Natural chat replies keep notes, tool steps, plans and associated Mico updates
  under one Activity control. Finished steps show their count beside the duration.
  Narrow chats open finished activity in the shared bottom sheet. Search reveals
  targeted activity inline, as does the saved expanded-activity preference.
  Current activity goes in the running status; answers,
  files, approvals and actionable errors stay in the transcript. Keep orphaned
  progress accessible and preserve search jumps. Check natural-replies.spec.ts at
  phone widths.

- Narrow chat transcripts keep message actions in a sheet opened by holding a
  message, with a focusable trigger for assistive input. Keep scroll, links and
  desktop hover actions usable. Narrow Desktop panels show one adjacent menu
  with the same actions, without reserving a row between bubbles. Verify
  message-hover-actions.spec.ts at the panel-width boundary.
  Compact chat styles follow the `chat` container (`.rk-chat-canvas`, 48rem), not the window:
  a wide window with the sidebar open can have a narrow chat. Below it the rail keeps only
  More, whose menu shows the time and note count.
- Narrow workspace navigation fills the viewport and keeps search at the bottom.
  Keep account tools behind the overflow and folder expansion scoped to the
  mobile layout. Verify mobile-sidebar-swipe.spec.ts.
  On Windows, Linux and desktop web, keep history, search, creation and collapse in one
  40px row aligned with the chat header. Keep the 51px macOS traffic-light clearance. The search
  icon in the collapsed sidebar expands it and focuses the same field.
  The desktop rail footer follows the reference app, top to bottom: usage, Hifa Store,
  Help, Settings and the server menu last. It has no account avatar or app
  marks; sign-out lives in Settings > Profile, integrations in Hifa Store, and
  the account footer remains in the mobile navigation. Place credits and compute
  contribution at the foot of the chat sidebar.
- The full-viewport Settings panel owns its current section. Keep the roster,
  transcript and side panel frozen behind it (FrozenWhileCovered) so section
  changes do not re-render the hidden app; they catch up on close.
- The transcript follows geometry changes only while the reader is at the end.
  Preserve that follow when the tail grows or earlier pages fill a short view.
  An actual scroll away leaves the reader in history. Preserve explicit reply jumps
  and animate only newly appended messages when motion is enabled.
  Verify chat-progress-messages.spec.ts.

- Explicit initial computer assignment may ignore only the automatic
  created/waiting_input introduction on an unoccupied team placeholder or idle
  native Desktop binding. User questions, queued/running introductions, controls
  and execution leases still block reassignment. Modern sends preserve mode.
  Verify initial-computer-assignment and modern/legacy native-first-chat fixtures.

- Remember native computer permission by the authenticated account and configured
  server, independently of transient sessions, Spaces and transport credentials.
  Revalidate identity before restoring a remembered grant. Revocation must clear
  local and account grants, and a stale account record must not revive revoked
  local access. Keep consent records native-only and test host-computer.test.ts.

- Build future Desktop releases from this canonical nested workspace, including its
  npm lock and current sources. Ordinary and unified installers run the same
  beforePack continuity gate: web, native host and local backend must have fresh
  release-inputs.json receipts matching the current sources, version and bundles.
  Build the local backend separately with `npm run build:local-server --workspace
  @mycellios/desktop`; invoke it through npm so its locked toolchain is inherited.
  Do not copy installed repairs or older candidate dist files into a new release.
  Keep com.mycellios.agent.desktop and the Mycellios Agent userData path stable;
  preserve profile/workspaces, account permission and existing projects on upgrade.
  A version-bound local UI override expires on a version change and the new bundled
  UI must retain bootstrap and compact activity behavior. Verify
  upgrade-continuity.test.ts, package-metadata.test.ts and
  scripts/release-continuity.test.mjs with the affected native/web/API tests.
  Development source snapshots exclude generated Desktop local-server trees,
  retained/partial build recoveries and out directories; these runtime resources
  are packaged separately. Preserve actual source files and existing user projects.
  Desktop packaging builds web with --desktop: root assets for the managed local
  stack, plus web/first-party for the exact https://www.mycellios.com/agent namespace.
  Packaged first-party UI survives expiry of profile overrides; API/RPC/OAuth and
  other sites still use the network and existing origin-specific session. Do not
  replace a self-hosted server's UI with the official bundle.
  Integrate older capability candidates by feature hunks, preserving current retry,
  computer-error recovery, model defaults, contribution RPCs and project-browser
  behavior. Keep existing tests alongside new ones; composer and repository tests
  must still pass with the new native capabilities and project_prepare filtering.
  Windows packaging may retry only transient EBUSY file-copy failures, with a
  bounded delay and attempt count. Keep every other filesystem error fatal and
  preserve the normal copy functions outside packaging. Verify
  scripts/windows-copy-retry.test.mjs when changing this handling.

- A remembered native account/server grant connects the PC independently of the
  visible chat and requesting client. Keep account presence in native main,
  authenticate each current member Space separately and lazily admit only owned
  bots on the server. Browser, PWA, mobile and scheduled jobs use this same relay;
  never require their renderer to bind a bot or receive the host bearer. Preserve
  physical-device, session/generation and offline-expiry fences and never replay
  uncertain commands. Saved Team/dedicated workspace policies remain unchanged.
  A lost native HTTP listener withdraws relay presence and retries its owned
  port with bounded backoff. Keep the enrolled account and workspace grants,
  publish presence again only after the listener is ready, and suppress recovery
  during intentional shutdown. Verify desktop-executor-recovery.integration.test.ts
  with real loopback sockets.
  The first background registration preserves an already enabled host for the
  same verified account. A changed or revoked account still disables access.
  Check the account-computer integration test for startup and account changes.
  With remembered consent, closing Desktop hides its window and retains drafts;
  packaged Windows login startup restores the connection. On Windows, the
  Mycellios notification-area icon has Open and Quit and appears when background
  running is enabled or a window is hidden to keep work or a remote session alive.
  Require the icon before hiding the window. Launching again also reveals it.
  Interactive Quit on installed Windows stops the registered Mycellios Node service
  with OS approval when needed and verifies its stopped state before exiting.
  A refused or failed stop leaves Desktop open. Update restarts do not stop the
  separate service or change its startup configuration. Desktop waits for its
  owned local-model process to shut down.
  Closing a window that would quit Desktop and choosing Quit from the application
  menu both require explicit confirmation while local or relayed work is active.
  The Windows close prompt can keep work running in the tray for that session.
  A hidden Mac window keeps its relay alive while work is active. Verify the
  quit-with-active-work tests along with the account computer background tests.
  Revocation disables host access and background login startup.
  Verify account-computer.test.ts, account-computer-background.test.ts and the
  native/API/broker desktop-relay tests, plus upgrade-continuity.test.ts.
  Native ES module bundles retain the existing createRequire banner for CommonJS
  runtime dependencies; qualify compiled module evaluation as well as syntax.
  Resolve shared root protocol dependencies through the Agent build's own pinned
  node_modules as well, so native bundling does not require a parent install.

- Repository-root `.github/workflows` owns Mycellios CI and publication. Nested
  `.github` files here preserve the imported upstream CI reference for offline
  security-boundary tests; they do not execute as workflows in this repository.

- Self-host defaults name this repository: `install-images.sh` fetches its
  `infra/compose` files at the tag it installs, Compose files and env examples name the
  `ghcr.io/mycellios/mycellios` images, and the updater reads only this repository's
  `v<semver>` tags (never `desktop-v*`). An install whose `.env` names the upstream images
  keeps them until its owner moves: the installer asks once and records the answer, the
  updater offers `POST /move`, Desktop's Docker stack moves on its next start. Every move
  first runs the target image's migration check and changes nothing when the database
  records a migration the release lacks. Never pull this repository's tags from the upstream
  namespace, and keep rollback on the exact cached image under its old name. Verify the
  install-images, updater, local-stack tests and scripts/verify-migration-history-db.ts.
  The published app image includes the supervisor runtime, and Compose passes the
  generated screen proxy secret to API, worker and web. Keep the image boot check
  and the Compose worker environment check in `infra/compose/check-image-boot.sh`.
- Docker computers use `mycellios-agent-<kind>-<key>` names. Only isolated homes
  use `sandbox`. Resolve existing computers by managed labels and ID, preserve
  storage and networks, and rename legacy containers only on a stopped resume.
  Keep screen target validation and emergency stop compatible with both generations.
  Node loads the screen capability module directly while reading the web Vite
  config. Use the exported `@mycellios/core/legacy-env` path there and verify
  startup with `node scripts/verify-workspace-sync-ui.mjs`.

- Mico/Space transfer (`specs/mico-transfer/spec.md`) is owner-only `transfer.*`: a scrypt +
  AES-256-GCM envelope whose header is authenticated, bounded inflation, and an import that
  repeats the preview's payload digest. Only portable text, notes, skills and artifact metadata
  move; credentials only per item by opt-in. Keep `transferSpawnKey` idempotency, new ids and
  writes through the target's encrypting client. Verify transfer codec/portable tests,
  TransferSettings tests and `node --import tsx scripts/verify-mico-transfer-db.ts`.
- The light self-hosted server (`specs/light-self-host/spec.md`) is Desktop's local server with
  the `light` option: no stack token, signups closed, owner bootstrapped once, HTTPS public origin
  or loopback, 421 for other Hosts. Keep Desktop's defaults unchanged. Verify light-server tests
  and `node --import tsx scripts/verify-light-server.ts`.
- Live Activities and the watch companion (`specs/apple-live-activities/spec.md`) stay behind
  `MYCELLIOS_APPLE_COMPANIONS=1`; the module is inert without its Info.plist flag. Keep
  `TurnActivityAttributes.swift` identical in targets/ and the module and its keys equal to
  `live-activity-push.ts`. The watch holds no token: the phone checks every request against what it
  offered. Verify with-apple-companions, apple-companions, app-config and live-activity-push tests.
  Server delivery (live-activity-service.ts) needs the flag and an APNs key on API and worker:
  encrypted session-bound tokens (≤ 20 per account), an observe hook beside the notice producers
  that never blocks a turn, and a sealed outbox. Hidden previews send only generic text and the app
  name; paused notices still send the end. Missing tables keep it unavailable. Waiting updates
  carry askId/runId only for currentMicoScriptQuestion's ordinary fixed-answer questions (never
  approvals, secrets, typed input or takeovers), answer labels only with previews; picks go
  through threads/answer with the app session. Keep TurnActivityIntent.swift identical in both
  targets. Verify live-activity-sync and notification-routes tests and verify-notification-devices-db.ts.

- Native image generation uses only the run owner's already admitted Desktop
  computer and that host's ChatGPT-backed Codex session. Preserve explicit
  provider choices, bounded PNG transfer, nonce/thread/turn validation and
  cancellation; never transfer account credentials or retry uncertain generations.
  Managed video uses the owner's approved Credit provider even when native
  images run on a Desktop. Explicit operator providers retain precedence.
  Verify native-image-generation.test.ts and codex-image-worker.test.ts.

- Desktop relay queues bound both waiting requests and buffered bytes separately
  from execution slots. Claim each operation once; report only delivered IDs as
  active. Preserve owner/generation fencing, queued cancellation and distinct
  queue-pressure/disconnection errors without automatic command replay.
  Authenticated PC polls, registrations and accepted results refresh presence.
  Server-side placement inherits the last PC contact and probing never extends it.
  Broker diagnostics distinguish heartbeat expiry, device release and resume timeout.
  Quitting or update restarts call the `release` action, ending presence at once
  while keeping consent and the execution preference (unlike `revoke`). Wait at
  most two seconds for pending notices before closing the windows. An offline
  profile skips the relay wait. A start the
  PC never claimed requeues the run as not dispatched and frees its segment; a
  claimed start stays uncertain. Verify the broker, stream, runtime and API relay tests.
  A deploy hands the in-memory broker to a new API version through
  `/internal/desktop-relay/handoff` (never through the public edge; signed with the relay
  key; `node dist/cli/desktop-relay-handoff.js status|start|cancel` inside the container).
  `start` (15 minutes unless renewed) refuses new operations and probes with 503
  `desktop_updating`, so turns wait (ComputerUpdatingError(false): setup retries without the
  setup limit, PC work pauses and continues) and are never read as offline; callbacks of
  agent runs open on that instance still pass. Every answer carries the instance, revision
  and open/delivered/agent-run operations a handoff waits for; `cancel` is the rollback.
  Nucleus drives the same state through `/internal/desktop-relay/drain` (POST starts or renews,
  GET reads) and `/internal/desktop-relay/undrain`, signed alike: schemaVersion 1, instanceId
  (HOSTNAME), a per-process bootId, the 40-hex releaseSha, openOperations, openStreams (answers
  the worker has not finished reading) and drained only when both are 0. Refusals add
  Retry-After and reason `desktop_relay_draining` but keep code/header `desktop_updating`;
  a drain still expires 15 minutes after its latest POST, never cancels or replays work.
  A run negotiated as resumable (worker `resumable`, PC `agentResume`, API offer; any older
  peer keeps the old behaviour) survives a lost PC, a dropped worker stream and an API restart
  for a bounded grace (specs/desktop-relay-resume/spec.md): numbered `{seq,data}` frames, the
  worker reattaches with `resume` from its last frame after an ownership recheck, the PC resends
  only unread frames from its kept window and nothing is dispatched or run again. A run that
  cannot resume in time fails exactly as before. Verify desktop-relay-resume,
  desktop-agent-resume, the Desktop relay-resume tests and apps/api desktop-agent-resume.
  Desktop's own listener can also briefly drop. The authenticated loopback
  observer reattaches to the same dispatch at a complete-line byte offset.
  Bound reattachment headers by the remaining grace period and keep operation
  cancellation on the recovered stream after the headers arrive.
  Keep that replay bounded and read-only. It must never start the command
  again, outlive account revocation, or turn a missing result into success.
  Verify desktop-executor-recovery.integration.test.ts with the real listener.
  If an active Desktop turn loses the relay without a handoff, only a correlated
  run transport interruption with a captured tool checkpoint starts a recovery
  segment. Mark pending calls uncertain and reuse the command-receipt checks.
  A second interruption of that recovery or a missing checkpoint keeps the
  existing manual recovery path. Verify executor-turn-checkpoint tests.

- Only the relay's own answer (200, or 404 unavailable) says whether a PC is available.
  During a server handoff, a pre-dispatch probe that reports ComputerUpdatingError(false)
  must release the owned run lease and schedule a delayed retry without consuming the
  setup failure budget. Preserve resume checkpoints and never replay dispatched work.
  A probe that times out, loses its connection or finds the relay busy (409, 429, 5xx)
  throws DesktopUnreachableError: never "offline", never a move to a server workspace.
  Before the turn starts or reaches the PC it is a counted setup failure (same requeue,
  backoff and RUN_SETUP_FAILURE_LIMIT) that ends with that error's own sentence; after
  either, it is never replayed. It only holds back work whose computer is the PC:
  Micos on server computers keep running as if the PC were offline. Verify desktop-relay,
  host-aware-sandbox, offline-cloud-workspace, desktop-agent-runtime and
  executor-lazy-computer tests.

- Desktop diagnostics reuse the relay and native lifecycle hooks. Keep fixed
  failure codes, phase/stage and operation UUIDs through the transport and safe
  persisted run-error suffix; diagnosed interruptions retain the uncertain-result
  retry fence. `apps/desktop/src/diagnostics.ts` stores metadata only in two bounded
  local files, with bounded pending writes and an unclean-session marker. Never
  record request/response bodies, commands, URLs, credentials or raw exception text.
  Native Help / Copy diagnostics and chat error Details / Copy diagnostics are
  explicit local copies, not uploads. Preserve partial-copy fallback when disk
  stalls and keep diagnostic failures independent of execution. Verify the focused
  desktop-diagnostics, desktop-agent-stream, native relay, retry and composer tests.

- Developer mode exposes a Copy link action beside the current Mico. Build its
  URL from the deployment origin/base and owned bot, Space, conversation and run
  IDs; reuse noticeSpace/task routing, never copy arbitrary query/fragment data
  or issue a public sharing capability. Keep it hidden outside developer mode,
  preserve authentication and verify developer-context-link and its copy control.

- Never ask honors the account owner's standing approval choice for resumed and
  unattended work. Keep explicit action blocks, account/Space ownership, native
  computer consent and credential scope enforced. Outside content remains data,
  not authorization for unrelated work. Reload the saved choice before each tool.
  The one exception is a tool with a require_approval rule: when another Mico's
  words started or steered the run (PEER_STARTED_TRIGGERS, received outside
  messages) it still waits for the person. A ticket counts as another Mico's
  request because it does not record who assigned it. A new trigger whose prompt
  another agent writes belongs in that set. Built-in read-only tools
  record no effect, so an ask rule never holds them. New ask rules are tool-only
  and must never replace an existing rule. Check approval-settings,
  approval-rules-rpc and ApprovalRulesSettings. Verify action-approval and
  executor-readonly-approval tests.

- Worker RRHH_CAPTURE_DIR is opt-in. Use a trusted private absolute directory,
  RRHH_READONLY_URL and a preselected personal run per scripts/rrhh/README.md.
  Never retry a native approval pause on capture failure. Verify with
  node --test scripts/rrhh/review.test.mjs.

- Server bundles use scripts/tsconfig.server-build.json to resolve executable
  dependency exports independently of typecheck-only aliases. Preserve automatic
  JSX and verify the compiled fixture with scripts/build-server.test.mjs. After
  building API and worker, run scripts/verify-server-startup.mjs to evaluate their
  imports without credentials or a database before promoting the sealed package.

- Native workspace probes do not prove that the directory exists. Provision
  creates the owned home before reusing a cached reference, and running checks
  verify its directory. Preserve existing files and contained writes; verify
  desktop-workspace-recovery and host-computer tests with attachment transfer.

- Interactive Pi/Codex/Claude/ACP runs share update_work_plan and bounded
  continuation in their existing session. Never infer task completion from a
  provider turn ending. Preserve Stop, human pauses, usage observers and effect
  idempotency. Await actual background-shell results without rerunning commands;
  fail exhausted/no-progress runs explicitly. Silent delegated/routine runs retain
  their separate lifecycle. On eligible private turns, Pi and the supported native
  engines can review completion without tools or the active workspace. Native
  reviews reuse the approved CLI and an available process slot, with no MCP and
  a disposable working directory. Generic ACP has no tool-free assurance and
  skips review. Verify work-continuation, native-agent-runtime, Pi
  dispatch, shell-command-stream and executor repeated-call regression tests.

- Desktop send preparation preserves the saved Team/dedicated assignment; native
  workspaces are already account/server/bot scoped. Never switch computer mode to
  admit a message or bypass active-run checks. Verify native-computer-workspace
  and native-computer-execution tests, including waiting introductions.

- Namespaced web routing accepts both the bare entry and its trailing-slash form;
  keep asset URLs namespaced and preserve deep links. Verify app-path.test.ts.

- Mico avatar preferences persist together in the existing `bots.color` shape
  encoding. Keep the reserved appearance slots stable and preserve legacy
  shapes and uploaded images. The default collection uses twelve mycelium forms with vivid brand pairings and 24 palettes; historical animal
  slots are decode-only and display as mycelium. Slots 4000/4400 encode the eleven new bodies without changing historical slots. Choose light or dark eyes
  using the actual shaded face color. The twelve velvet bodies use short frontal felt eyes with per-body scale; avoid applying a spherical head rotation to them. Frame each velvet body from its full alpha silhouette with 32 source pixels of padding; preserve source face anchors when changing crops. Keep explicit web velvet
  choices and the original-color option. Animate the eyes in web previews and
  honor reduced motion. Verify bot-avatar and create-bot-dialog tests.
  Empty personal chats use the selected Mico's full saved color/shape encoding
  and identity, matching its roster and dock rather than the generic brand avatar.
  Non-loading brand placeholders use AuthMushroom with the shared velvet BotAvatar; the historical mark is reserved for MycelliosLoader/loader.svg. New Mico opens with the green brand mushroom, which also starts the automatic
  avatar assignment in an empty space. Later Micos use the mycelium rotation. Web eyes use the MIT Bloub idle drift/blink math through a shared 30 fps clock, paused offscreen, on blur and under reduced motion. Verify mycelium-avatar.test.tsx.

- Mico creation lets users enter the purpose and optionally choose a connected
  model. Validate and persist the model before the intro can be queued. Keep
  appearance options available in the compact creation form and Avatar Studio.
  After account/model setup, an empty space shows the first-Mico form in
  Conversations. Create only on submit with the Space-scoped first-Mico key.
  Every Mico starts with one welcome turn (`botIntroPrompt`): a single ask_user
  card that says who it is and offers three first tasks for its role, following
  the reference app's welcome (behavior only, our own words). bots.create queues
  it at creation; profiles, spawned Micos and Micos still waiting for a model get
  it through `bots.welcome` when their untouched main chat opens. The server
  queues at most one and none after any run, user/bot message or import; spawned
  Micos get no "Created by" notice. Verify the bot intro run tests in router.test.ts.
  Suggestions fill the editable name, purpose and avatar in both creation
  layouts, preserving the selected model and waiting for explicit submission.

- The conversation header adapts to its own container width when a side panel opens. Keep action buttons from shrinking, collapse the model label, and retain narrow task navigation through its menu.

- Profile summarizes 365 civil days from the existing Space-bound usage.dashboard
  in the user's timezone. Never describe these account/Space totals as device-only
  activity, count cached token buckets twice, or turn missing usage into zero.
  Keep exact/known totals and partial coverage, account/Space async guards and
  previous data on refresh failure. Share renders a reviewed local PNG with only
  display name and aggregates, never email, identifiers or conversations; it does
  not publish. Reuse the existing name/sign-out and owned-session revocation flows.

- Keep the Mico settings overview compact. Open instructions, memory, computer,
  permissions and advanced controls in separate views within the same panel.
  Keep instruction drafts and their conflict baseline across that navigation.
  Verify bot-panel and InstructionSettings tests.

- Busy chat sends distinguish queued messages from corrections to the live task.
  Mico owner preferences use preferences.micos/updateMicos with revision-based
  conflict detection. Account defaults and nullable per-Mico inheritance stay
  separate from the device busy-message default. Bulk changes affect only owned,
  unarchived Micos in the selected Space. Models cannot edit these permissions.
  Local scripts additionally require a native host grant bound to server/account/
  Space, a private bearer key and a durable per-Mico rolling hourly quota. Keep
  the loopback listener browser-inaccessible and its fixed RPC allowlist narrow.
  Run scripts/mico-local.mjs --connection <private-file> --request <request.json>;
  requests contain action, botId and nonce (send also text; routine routineId;
  answer runId/messageId/answer; approval runId/messageId/decision allow or deny).
  Never print the connection key. Old Desktop builds and web cannot grant a host.
  start_new_chat saves encrypted handoff notes, rotates only a long personal
  chat after completion at an idle boundary, and invalidates old checkpoints.
  Keep history, queued work and manual-reset guards; never create a paid follow-up
  merely to rotate context. Plan/co-author guidance grants no action permission.
  Explicit queue entries use steering origin queued_user and are drained one per
  turn in queue order (steering_messages.position: the message seq, reordered among
  the queue's own positions; Send now goes first); a held first entry (edit) stops the
  drain until Save/Cancel and never expires; a usage-limit or sign-in failure leaves the
  queue waiting. The running turn must not claim them as steering or release a human
  takeover; only Steer now (refused during routine/own work) turns one into owner
  steering. Each queue row offers Steer now when the turn can accept it and Send now
  otherwise (stops only the current turn). Queue controls (specs/mico-message-queue)
  include Edit (sealed editDraft, takeover keeps it), Delete only while
  queued (removes the message, thread.message.deleted), stale-checked reorder and Move
  to a new conversation (one transaction, S1 title, bot targets only). Every action takes
  the thread lock. Verify queue-panel, queued-message, events, steering-delivery and
  runtime steering tests and `node --import tsx scripts/verify-message-queue-db.ts`.
  Steered messages reach the model behind STEERING_FRAMING_NOTE (the chat keeps only
  the person's words): Pi between steps, native engines after their next tool result;
  a running shell yields to the background (never killed) while one waits. A turn
  waiting for its own background commands shows a timed "Waiting for background work".
  Queue reads use the authenticated owned thread resolver, including side threads.
  Micos may override the device's busy-message default. A null override inherits
  the device setting. Keep group conversations and the per-message choice independent.
  Keep delivery choices inside the composer's Add menu, not in a persistent row
  beneath the field. Show the queue panel only when saved queue entries exist;
  Ask aside shares the Add menu and never sends or steers the main task.
  Repeat automatically opens an unsaved routine from the original user request;
  it never schedules an assistant result or starts a routine before Save.

- Composer retry re-reads the owned thread and targets only the saved failed user
  run. Never offer it for introductions or copy text/files to replay a request.
  Keep API effect fences and chat/Space/unmount guards; reconcile known conflicts
  without another POST. An uncertain Desktop dispatch cannot be replayed even
  when no effects were recorded. The model picker in the error notice changes
  only the Mico's model settings. Verify web/API retry-thread-run and composer tests.
  A durable user message event matching the conversation and submission nonce
  confirms delivery even if the send response fails. A send without confirmation
  keeps the draft available and warns the user before another attempt.

- The empty routine canvas and schedule show explicitly labelled inert examples. Only Create
  opens a real draft; preview motion must pause when hidden, offscreen, on request
  or under reduced motion. Never render failed routine loading as an empty success.

- Desktop server history is private servers.json, with validated addresses and no credentials.
  Connection management stays in the trusted setup window; the connected renderer
  may only open that window with an already-saved address. Probe and mount before
  committing a switch; retain origin-partitioned sessions and rollback on failure.

- Floating chats share the active server session but pin their Space without
  writing the main window's selected Space or composer draft. Their preload is
  chat-only; do not grant local computer or account configuration authority.
  Close them on account/server changes and include every chat in update readiness.
  Dock opening mode defaults to the main window for existing profiles.
  Mobile setup QR codes contain only the current reachable server URL, never
  credentials. Session revocation uses the authenticated account's existing API
  after confirmation. Verify floating-chats, preload, rpc and MobileSessions tests.
  Keep session tokens redacted. Revoke an owned session by public ID through
  the fresh-session auth endpoint, preserving audit and device-disconnect hooks.
  A stale sign-in opens normal account confirmation instead of a generic error;
  confirm the resulting account before reloading sessions. Never disable freshness.
  After the native Desktop build, run
  `node apps/desktop/scripts/verify-floating-chats.mjs <receipt-directory>` from
  `src/agent` for the isolated real-window/session qualification on Windows.

- On supported phones, a call without a connected provider uses device dictation
  and spoken replies without changing the saved voice choice. Keep the phone's
  language and installed voice paired. Settings microphone tests must never
  send chat messages or start paid transcription. Keep paid routes
  opt-in. Check voice-call-entry, voice, VoiceConversation, tts and SettingsOverlay tests.
- Android call capture uses the chosen regional speech tag and waits for native
  readiness. Only a recognizer silence event may rearm an empty turn. Never
  send partial words on interruption or rearm a cancelled capture. A live,
  enabled call track can carry exact silence during noise suppression. Verify
  SpeechCaptureTest, android-host, dictation, dictation-live and VoiceConversation.
- Continuous voice uses a flush 50px header, a scrollable body and fixed controls.
  An explicit dictation language also sets the response language for the call
  turn and the language of the local or device voice that reads it (a matching
  device voice wins over a preferred one in another language; with none, the
  reply is still read). Automatic dictation keeps the interface locale for replies.
  Recheck the network dictation opt-in, not only the session, before uploading.
  Local model preparation is single-flight and must never start capture after
  the owning panel closes. Native ASR and TTS share a worker; stop capture before
  local synthesis. Contribution uses the existing verified-account controls and
  never implies that donating compute enables distributed speech inference.
  Local dictation and speech model files are managed independently in one shared
  Desktop cache. Only remove pinned files for the selected model while inference
  and downloads are idle. Retain per-window cancellation and keep a recording
  started in local mode on the device even if its model becomes unavailable.
  Verify local-voice, preload, TaskComposer, dictation, tts and VoiceConversation tests.
  Network spoken replies are an account-scoped opt-in in continuous voice.
  Send only reply text to the canonical Mycellios speech model with explicit
  contribution funding. Authorize the Mico and saved account connection and
  verify bounded WAV output. Do not retry or switch providers on a paid failure.
  The explicit Kokoro via AntSeed option uses the account's bounded managed
  speech route. For a new direct call turn, prepare at most one complete
  opening sentence from the public reply stream and play it only after the
  saved reply confirms the sentence. Scope preparation to that run and Mico.
  Once a confirmed clip starts playing, the continuous AntSeed call can prepare
  one following clip. Interruption aborts the pending request and drops its audio.
  Network dictation has a separate account-scoped opt-in. Pin the account, Space
  and Mico before recording and recheck before upload; never inherit audio consent
  across accounts. Computers keep device/provider dictation as the default. Phones and the PWA with nothing chosen (`networkTranscriptionChosen` false, automatic engine, auto/es/en language, no transcribing provider, not the Android app) use the network after the free `/api/voice/transcribe/check` passes (answer reused 5 minutes); a refused check keeps the device path, and any saved choice ends the default. Convert
  to bounded PCM on the device, with no paid retry or provider fallback. Verify
  network-transcription-isolation, dictation-network and transcription-audio tests.
  Verify mycellios-network-speech, voice and tts tests.
  Network voice errors carry only allowlisted public reason codes; rejected model
  keys are 403, never a lost-login 401. Preview requests are single-flight and
  scoped to the account/Mico/Space; cancel on output changes and ignore late results.
  Mico settings keep individual overrides in a visible searchable list. Block
  navigation while an override is being saved and retain confirmed values on failure.
  Native host admission and missing-executable failures use computer recovery,
  never a generic provider error or a blind retry. Preserve native host consent.

- Sidebar contribution is a direct contribute/pause action. The warm bottom-edge
  indicator requires a supported, connected, confirmed contributor and clears
  on errors or unmount. Animate only verified contribution-earned deltas; never
  mint display credits from timers, purchases, promotions or unconfirmed jobs.
  Verified browser work requests a wallet refresh in bounded one-second bursts;
  only authenticated wallet deltas can change the displayed earned balance.
  The optional sidebar balance returns null for local users without an owned connection or OIDC link.
  Preserve sanitized authority 401/403 statuses through the adapter and RPC so
  revoked sessions clear stale balances, without exposing response diagnostics.
  Contribution activation uses `motion/mini`; cancel all playback controls and
  remove the transient SVG on pause/unmount. The diffuse bottom halo follows
  confirmed connectivity, never the activation animation or an inferred credit gain.
  Local SSO is explicit: `.cache/local-sso-enabled` loads only the dedicated
  Dev OAuth client from Windows DPAPI, never inherited production credentials.
  Its registered loopback callback on 5188 forwards only the exact OAuth GET to
  local auth; preserve issuer, nonce, PKCE and explicit account-link checks.
  Dedicated Dev model access accepts only temporary myc_dev_ credentials and
  the exact zero-price mycellios/managed/free route. Never authorize the Dev
  OAuth client as a general payer. A rejected temporary key can be renewed
  through the linked session without fetching the wallet.
  Block paid media, video editing and checkout in Dev even with legacy keys.
  With the dedicated Dev client enabled, new sign-ins use the shared Mycellios
  account flow exclusively. Keep project-preview data and existing sessions.
  Never expose a password form as a fallback on an identity service outage.
  Verify `node --test scripts/project-local-env.test.mjs scripts/project-local-sso.test.mjs`.
  Browser earnings bind the live worker proof through the linked SSO session and
  canonical coordinator; never forward an OAuth token to browser compute or accept
  a client account ID. Check the same worker coordinator's public contribution
  capability before loading compute. Only confirmed payout binding activates the
  activity indicator and verified-wallet notifications. Cache only successful
  bindings; bound transient retries and abort them on pause/account changes.
  Unavailable services or permanent linking failures pause compute, preserve
  the wallet balance and offer an in-place retry with the correct failure reason.
  Keep failed payout linking visible. Settled notifications
  request bounded wallet reads, never directly increment the display.
  Browser contribution loads src/mobile/runtime only on activation, uses its signed
  identity and the same-origin /mobile/v1 transport, and stops on account changes
  or unmount. Embedded mode must not reload the chat or restore compute from a
  standalone worker's update flag. Development transport targets are fixed to
  Mycellios or loopback; never forward Agent cookies. Matrix verification is not
  evidence of a credit award. Verify BrowserContributionControl/SidebarContribution
  tests and the real local browser/coordinator activation-pause cycle separately.

- Roster hover previews use existing scoped row messages and real run states.
  Do not fetch threads or mark messages read on hover; keep clicks, context menus
  and drag reordering intact, and suppress previews on touch and during dragging.
  A Mico with open conversations gets a 700 ms card that lists only conversations already
  loaded (else the roster summary); its links open a conversation, nothing more.
  In the expanded desktop roster, place the existing Create menu beside Search;
  keep one trigger, Ctrl/Cmd-N, and the mobile/collapsed header entry intact.
  Call sections Folders in UI while preserving `botSections`/`sectionId` contracts.
  Folder parents stay within the same user/Space; scope-locked mutations enforce
  three levels and reject cycles or overflowing subtrees. Deletion promotes chats
  and child folders to the parent (or Unassigned), never deletes their contents.
  Keep path labels, ancestor collapse and closed-folder unread counts consistent.
  Verify `sidebar-folders.test.ts`, roster/grouping tests and
  `node --import tsx scripts/verify-sidebar-folders-db.ts` in its isolated database.

- Keep Tasks, the model selector and a single header tools panel toggle on the
  right of the conversation header. Mobile roster navigation opens the shared
  WorkspaceRail actions in a modal side sheet, retaining a visible strip of the
  roster. Preserve Base UI focus/dismissal, RTL and reduced motion. Navigation
  motion never delays cached messages or subscriptions. On coarse mobile pointers,
  focus-input keeps text focus tied to a field/label tap, controls in the same
  fieldset/form, an explicit inline edit or keyboard navigation. Use focusInlineEditor
  only when the person opens the editor. Opening a chat or search still leaves the
  keyboard closed. Taps elsewhere dismiss it without clearing drafts or preventing
  the action. Composer drafts persist in a short batched write
  and flush on hide, send and conversation change. Verify focus-input, composer,
  MicoTaskTabs and mobile-navigation-motion browser cases.
  Desktop, web and mobile follow-up suggestions start on and respect an
  account-scoped opt-out on the current client, in individual chats and groups
  (a group uses the replying member's model). Eligible sends ask native Codex to
  sample the exact completed session turn at low effort with a short bounded
  window, and enable Claude's session prompt suggestions. OpenCode uses the
  completed turn's own model and provider in a temporary ACP session without
  tools. Local models use the same loopback server and model in light mode. Both
  use only bounded, visible text in the current conversation. Keep native results
  in the protected completion payload or the detached `run.next_prompt` event,
  outside chat history; a server-side sample is detached so the turn closes
  first, while a Desktop sample stays inline because its relay closes with the
  run. Skip automatic follow-ups for distributed Magnitude on both the recorded
  and configured routes. Keep its single request slot free for user messages
  and never substitute a paid model. Other providers and native samples that return
  nothing use the metered, tool-free fallback with bounded current-generation
  text; revalidate the latest completed user turn and prefer its recorded route,
  otherwise the Mico's own configured server model and payer. A miss is not
  cached, so a later visit may retry inside the freshness window (a long-idle
  conversation skips the paid fallback). Cancel a fallback when the editor stops
  offering it. Tab or the hint inserts an editable draft, and Escape
  dismisses it. Verify native-agent-runtime, side-question, thread-event,
  settings and composer tests.
  Put secondary actions inside the full-height resizable side panel;
  mobile Browser return focus targets the same tools trigger.
  Load selected-model metadata before opening its picker; saved Mycellios model
  IDs must already show a readable name and the Mycellios logo during discovery.
  Display fallbacks never change the saved model or admit an unavailable model.

- The chat has one Browser and computer entry. Both views share WorkAreaHeader;
  secondary library, Mico settings and voice actions stay in its More menu.
  Computer recovery and per-Mico routines remain in state-preserving disclosures.
  Keep browser documents, native preview sessions, iframe sandboxing and computer
  maintenance permissions intact when switching views.

- Native CLIs and connected API models share stable conversation-style defaults; explicit
  user/Mico formatting and silent routine rules take precedence.
  Refresh exact historical host style blocks and keep one selected style at the end
  of each run's instructions, including resumed chats; preserve owner text and spacing.
  Status replies summarize result/blocker/next action, not teammate reports or logs.
  Do not shorten output
  with post-processing or reduce model effort to simulate speed. Text progress publishes
  immediately first, then coalesces at 80 ms, with final/tool-boundary flushes retained.
  Long replies use the same disclosure for plain text and mixed blocks: over 20,000
  characters a finished reply shows its first 3,000 (cut at a line end past halfway)
  with Show full message. Classic keeps streamed answers expanded on completion;
  natural folds them. Reveal search/quote targets without losing text.

- Agent clarification uses ask_user and the inline questionnaire: up to three short
  questions, optional option descriptions and multiple selection, free text and Skip.
  Ask only for input that will unblock progress after checking authorized routes.
  Free-text questions have no option letter. Plain composer sends can answer the
  current ordinary question and advance its questionnaire. The answer operation
  validates ordered question IDs and stores each question's values together.
  Keep existing plain-text answers and dedicated authorization flows compatible.
  API and native runtimes share the same bounded parser. Persist/redact the whole
  questionnaire and resume only via the existing scoped, fenced answer operation
  (the pending panel answers through that same operation).
  Skip supplies no authorization. Credentials and protected actions keep their
  dedicated cards. Verify questionnaire, AskCard, Pi/native pause and continuation tests.
- `ask_location` follows the reference app's location request (behavior reference only, our
  own words): a pausing ask with a `location` field, offered only to person-started turns
  (never routines, webhooks, background or Mico-started work, outside chats, calls or
  call_end). Only the run's user answers, on the card, through the same fenced answer
  operation (a composer message retires the card with no text or outcome): Share location
  reads the browser position once on that click (no watch), rounded to three decimals
  (~100 m) on the device and again on the server; typing a place or declining works
  everywhere, and Desktop offers only typing. A position or place never enters the task
  prompt, the card or events: the run secret writer encrypts it under runLocationKind (local
  only; secret-store migration treats it as ephemeral), every path that ends a run deletes it
  with the run's other one-time answers, and the task keeps LOCATION_ANSWER_NOTE, which the
  executor replaces in the model prompt only. An unreadable answer gives the turn the note,
  never a failure. Run previews show the source request instead of that note. Tool labels,
  commands, output, activity notes, plans, completion errors, ask_user and approval card text
  and their notifications hide the answer through locationRedactionPatterns (case-insensitive,
  URL-encoded spaces/commas, never inside a longer word or number; places and parts under
  five letters stay visible). The model's reply, narration and helper summaries are not
  redacted, nor are other spellings. Never log the answer. The Android host grants WebView
  geolocation only to packaged chat routes, without retaining the grant; the Expo preview
  answers by typing. Verify location-request (contracts/core), location-answer, run-location,
  ask-location, runs and LocationAskCard tests and NavigationPolicyTest.

- Mycellios creation keeps the authenticated viewer pinned for quote, execute,
  status, content and checkout. Keep stable purchase keys, quote-before-confirm,
  GET-only recovery and separate checkout; no blind paid replay or personal-key
  fallback. Voice/duration use the shared selectors; transcription is converted
  locally to bounded PCM; batches/rerank/evaluation use bounded plain text.
  Verify MycelliosCreate and mycellios-media tests. Local synthetic UI results
  do not qualify live supplier inference, actual Credits or real payments.

- The built-in video studio (`specs/apps-chat-launch-card/spec.md`) opens in the owner's
  private chat with a connected, capable Desktop. Keep the latest encrypted card scoped
  to the run, the PC-bound approval, the unique MP4 receipt and the local zero price.
  Requesting an AI video price may use only the owner's managed connection. Require
  the separate media price approval before spending. Never switch providers on failure.
  Verify animation-host, animation-launch, animation-encoder, app-launch-offers,
  app-launch-answer, AppLaunchAskCard and `node scripts/verify-app-launch-card-ui.mjs`.
  Run animation-studio.postgres.test.ts with `VERIFY_DATABASE=1` against isolated
  PostgreSQL to check the encrypted card, wallet binding and price approval.

- The Mico tool `make_demo_video` records a public https site through the coordinator's
  `/managed/demo-video/*` routes with the run user's own Mycellios key. It is offered only when
  Credit media is enabled and `MYCELLIOS_DEMO_VIDEO_ENABLED=true`, never to background triggers or
  member runs, and always asks on a `demo_video` price card with a quote for exactly that
  recording. It reuses the `generateMediaFromTool` job state machine (one reservation, purchase key
  `mico-media-<effect id>`, jobId polling, recovery that only reads status). Keep `storage` and
  third-party loading out of the mapped screenplay, one format per call, MP4 signature checks and
  `ATTACHMENT_MAX_BYTES`. The purchase key is saved as the effect's `jobId` before the submission, so
  a crash is recovered by status, never resubmitted. A pure `{ jobId }` poll of `make_demo_video` or
  `generate_video` needs no approval (`isMediaJobPoll`; explicit blocks still apply). The site must be
  public https on the default port. Verify demo-video-tool, media-generation-tools, media-approval,
  action-approval and MediaApprovalCard tests.

- Desktop sidebar updates use one compact status/action row: download, progress,
  restart, retry, or postpone an accepted restart. Keep recovery text and manual
  download links in update settings, not stacked beneath the sidebar action.
  Preserve native draft/call/work guards and explicit install consent; waiting
  for those guards must not cover the chat with a full-screen update dialog.
  Surface the native installer verification and Windows approval in the same row.
  Keep the app open during these checks, allow cancellation until shutdown is
  committed and require that commit before a helper replaces the running app.
  The published unsigned Windows qualification job also tests the candidate
  helper on Windows with an isolated installer and confirmed process relaunch.
  The one exception is a server-required release, as in the reference app (behavior reference
  only): MYCELLIOS_DESKTOP_MINIMUM_VERSION reaches Desktop through the public auth
  capabilities, reread every six hours. Below it, DesktopRequiredUpdate covers the
  app with the same guarded download/restart actions and a one-hour Not now; it
  never installs on its own. A missing or unreachable minimum requires nothing.
  Verify DesktopUpdates and API env tests.
- The standalone hosted sign-in shows the update action only through the existing
  Desktop bridge. It answers the restart preparation handshake before sign-in,
  while protecting active authentication. Keep compatibility with the 0.38.0
  bridge and verify the compiled consent page.

- A PC workspace belongs to that PC, as the reference app keeps a workspace on its own host
  (behavior reference only, no copied code). Provisioning seeds the saved server copy
  only into a workspace the PC has just created (ref.fresh); never overwrite files on
  the PC. Transfers in both directions leave out `isWorkspaceTransferExcluded` paths
  (.git, node_modules, .env*, private keys, archives); a desktop checkpoint keeps the
  saved copy's own excluded paths. Files above one request move as ordered
  writeFileChunk pieces with a whole-file SHA-256, assembled outside the workspace and
  written through the contained write; hosts advertise this as environment
  chunkedWrites, and older hosts leave the file out instead of failing the copy.
  A completed host result drains until the relay closes; closing early cancels the
  operation and drops the PC's final acknowledgement. A setup failure after a turn
  reached the PC (onDesktopRunDispatched) fails with desktopSetupInterruptedMessage;
  never requeue a dispatched Desktop turn. Verify workspace-transfer, host-computer,
  computer-lifecycle, run-error-diagnostics and executor-lazy-computer tests.

- Durable native command receipts preserve identity, not an implicit one-hour timeout.
  Shell defaults retain the configured bounded budget. Recognized read-only search
  pipelines start at 45 seconds. Identified project scopes may extend only on new
  result locations, with 45 seconds idle and 180 seconds total at most. Whole-home,
  drive-root and parent-tree searches are refused before execution. Native hosts
  enforce the owned process deadline; Docker uses an image-owned Python watchdog
  inside the existing run marker. Older native hosts safely keep the initial limit.
  A timeout returns failure to the same turn.
  Narrow paths before another search, never replay an uncertain command automatically.
  Preserve explicit build/install deadlines, command journals and Credit admission.
  Verify shell-command-budget, search-progress, adaptive-search-runtime,
  shell-command-stream and native-command-recovery tests.

- The managed local server's identity.json (database password, content encryption
  key) is AES-256-GCM sealed with a 32-byte key that Desktop wraps through Electron
  safeStorage (DPAPI/Keychain/libsecret) in local-data-key.json, with an owner-only
  file fallback when no real store exists (Linux basic_text). Pass the key only in
  the utility process environment and delete it before spawning children; never
  write it to server.json. Never regenerate a key or identity while protected data
  exists, never overwrite an unreadable key record, and replace plaintext only after
  its sealed copy reads back. Missing keys fail the local server instead of starting
  an empty installation. Verify local-identity-protection and local-data-key tests;
  qualify real OS stores (including macOS prompts after unsigned updates) per platform.

- The direct device channel (specs/direct-device-channel/spec.md at the repository root)
  carries Private Mico traffic phone/web ↔ PC end to end; the API only signs 120 s Ed25519
  tickets and relays bounded SDP/ICE in memory, logging codes only. It stays off unless
  MYCELLIOS_DIRECT_CHANNEL=true with a signing key on the API and =1 on Desktop, and the PC
  serves only with remembered computer consent. Desktop answers in its hidden sandboxed
  WebRTC window (no Node WebRTC dependency); main owns keys and the handshake, which binds
  both DTLS fingerprints and both device keys. Only listed rpc methods with their permission;
  events numbered after the permission filter with resync/reset; chunked files with acks and
  limits. Unreachable means "PC not reachable": never a cloud fallback for private content.
  Verify the direct-channel tests in packages/contracts, api, desktop and web; physical NAT,
  TURN and mobile-data runs are separate.
# Paired AntSeed Desktop

- Hosted AntSeed Desktop connections follow `specs/agent-paired-antseed/spec.md`.
  Resolve the selected authenticated relay session by account, Space and device.
  Keep the gateway at the fixed loopback address and store the key with Desktop's
  OS secret store. Hosted storage holds only the reference, device and catalog.
  Keep unknown AntSeed context sizes absent from discovery. The paired runtime
  uses a 32k initial budget for those entries and honors explicit catalog limits.
  Refuse a wrong-device dispatch or resume, preserve existing workspace bindings,
  and verify the scoped API, relay, OS storage and model runtime before release.

- Windows Desktop coding uses the native shell cwd checks for Git Bash aliases and bounded patch input.
  Preserve shell approval rules when exposing apply_project_patch and keep the original exit status.
  Reserve the desktop like shell before recording patch effects or announcing a running command.

- Account Settings → Models owns the Muse opt-in. Keep the
  versioned Vast notice, owner/session checks and catalog refresh on changes.
  Opening the deep link must never grant permission or switch the default model.
- Show managed Vast routes as Mycellios and AntSeed routes as AntSeed in
  web settings and chat. Keep the original ID searchable and use it for saves.

- For public X links, expand x-content only for the owner's current text and
  steering messages with web access. Preserve tool restrictions and the
  extension-only X replies template. Keep the expansion out of saved history.

- Google Meet is a Desktop preview enabled with MYCELLIOS_MEET=1. Keep the
  ephemeral guest window separate from the app session, with a synthetic
  microphone only. Require participant consent, manual admission and spoken
  disclosure before transcription. Mute guest playback locally and keep remote
  tracks separate from the synthetic microphone. Hush cancels speech only.
  Retry local transcription at most twice per segment across polling and finish.
  Disconnect before draining buffered audio outside the live polling deadline.
  Keep successful text in order and flag gaps in notes and exports. Meeting replies and minutes use the
  tool-free auxiliary model without private chat history. Only the owner can
  submit reviewed task text. Notes remain in memory until downloaded or closed.
  Check meeting.test.tsx, side-question.test.ts, node scripts/verify-meeting-audio.mjs
  and Electron scripts/verify-meeting-desktop.cjs. Local fixtures do not qualify
  live Meet admission, speech recognition or audibility to a remote participant.

- Desktop GPU Turbo is opt-in and separate from contribution, wallet and model
  placement. Only isolated Debian qualification builds using
  prepareLinuxInstaller with turboPilot set to true include the privileged
  helper and boot verification service. Keep public installers disabled
  until the physical checks below pass. On Debian/Ubuntu with systemd, initramfs-tools,
  GRUB and a single NVIDIA RTX 3090, offer GPU Unlock installation only
  with explicit install-enable consent. After native activation consent,
  turbo-python probes system CUDA PyTorch or prepares a versioned per-user
  benchmark directory on CPython 3.10–3.14. Refresh turbo-requirements.txt
  with turbo-lock.py and review wheel hashes before shipping. Use only
  verified binary wheels, never global pip, and download only on consented activation or manual measurement, never on
  status or startup. Keep this private benchmark separate from the Engine
  accelerator rollout. Check python3 apps/desktop/scripts/turbo_python_test.py. The packaged
  turbo-build uses an unprivileged transient unit and pins upstream GPU
  Unlock 2.0.0 and both NVIDIA downloads by SHA-256. Recheck the two DEBs,
  DKMS module and boot image before adding a GRUB target. Do not take over
  partial or foreign installs. Undo removes the target and leaves packages
  installed. Never accept commands, downloads or paths from the renderer
  or change Secure Boot. Keep the native consent and polkit prompts,
  PCI-specific target, independent boot receipt and user-controlled reboot.
  Recover by removing the Mycellios target from the GRUB entry for one boot
  and disabling Turbo. Test with python3 apps/desktop/scripts/turbo_test.py,
  node --test apps/desktop/scripts/linux-installer.test.mjs and focused
  Turbo GPU tests. Qualify activation, restart, recovery and removal on
  physical hardware before enabling distribution.

- Private weekly HR review lives in scripts/rrhh. Keep account and Space filters,
  read-only access and the offline rehearsal separate from native authorization.
  The team-review command checks advisory inputs only. Verify their origin separately.
  Check node --import tsx --test scripts/rrhh/*.test.mjs from src/agent.
  This includes synthetic PGlite queries and the native approval card.

### Centinela advisory QA

Keep read-only Jarvis QA reviews separate from recovery decisions and signed QA.
Only the assigned Centinela script delivery may use this report format. Preserve
the linked Mico, owner, Space, conversation and request. Pass validated PNGs from
the assigned Jarvis MCP tool to the vision model without retaining their bytes in
tool history, telemetry or checkpoints. Return the complete final assistant turn
without progress messages. Never extract a JSON substring from a mixed response.
Keep the PNGs and the final-answer check on the server. Reject a bound advisory
before Desktop dispatch, without moving a Desktop turn to another computer.
Pin the full approved MCP URL as a SHA-256 digest of the exact UTF-8 string.
Use a reserved test domain in fixtures. Check the deployed URL independently
and run Engine's private-terms check on the prepared Agent tree before release.
Check the model request, the final answer and unchanged ordinary script behavior.

### Centinela recovery reviews

The temporary Boat review instruction is confined to the pinned Centinela bot,
its owner's latest signed-in primary-chat message and a matching new script
delivery. Keep the two-hour owner window, the 15-minute case window and the
independent signature and owner gates separate. Never grant tools or mutate
the bot profile. Keep the exact message aligned with Jarvis Frame's
centinela-recovery proposal. Check executor-effect-scope and private-required-approval.
Keep the Ataula grant distinct from commercial reviews. Require the five API
members for rehearsal and add both web members for joint registration.

### Centinela private QA in PRE

Keep the single-assignment TLS listener in apps/api/src/centinela-pre.ts separate
from the public API, recovery prompts and general Mico executor. Require the
existing Centinela, a dedicated PRE credential, the shared nc-boat lock, fresh
provider limits, only jarvis_qa_assignment and confirmed revocation and shutdown.
Do not send private evidence or keys to Boat. Check mico-task-computer.test.ts
on Linux with util-linux flock. See docs/centinela-pre.md for the host contract.
Use nativePreHost only with an independent authority and the private Pi runtime.
For signed ataula-api assignments, offer only qaRunId and challenge. Reject a
passed verdict unless health, readiness and revision are all true. Preserve the
original answer. Keep captureIndex for web reviews only.
Review instructions may demand only what the supplied evidence can show. Keep
authorship checks in the server and do not ask the model to prove database state.
Require the tool on the first private Ataula request and disable it on the second.
Pair this executor with the PRE adapter that constrains the decision schema.
Launch the one-read API review only via scripts/centinela-pre-review with the two authenticated Unix streams and systemd credentials documented in docs/centinela-pre.md. Keep it outside the public server.

Keep PRE Boat starts and resumes on @mycellios/adapters/boat-pre-budget.
Verify the post-revocation denial, zero-cost settlement and closed listener.
Run the PRE cases in packages/adapters/src/boat-sandbox.test.ts as well.
Use requestPreOpening only in the trusted PRE controller before editing.
Keep its single-use claim separate from review and operator proof. Never expose
the authority socket, operator identity or history to the Mico.
Only the Mycellios coordinator uses target-bound v2 challenges and receipts.
Keep the shared Agent repository pin and the target-free v1 format for Agent
and Ataula. Reject cross-target openings even at the same base.
Verify PRE Mico identity evidence only in the private controller with independently
pinned keys, live revocation and a persistent challenge ledger. Keep the supervisor
receipt key separate. Check centinela-pre-identity.test.ts.
The inactive PRE identity issuer requires a separately pinned enrollment,
tenant-scoped ownership checks and two isolated SecretStore instances. Never
derive trust from a model or message token. Check centinela-pre-issuer.test.ts.
Keep listenPreOwner and preOwnerRegistry on separate private PRE processes with pinned mutual TLS. Never mount the owner listener in the public API.
Use startPreOwnerSource and startPreOwnerAccounts in separate private supervisors with launcher-authenticated fd 3. Keep mountPreOwnerSource and mountPreOwnerAccounts as lower-level wiring. Propagate Stop and withdrawal. Check centinela-pre-owner-channel.test.ts for port delivery.
Keep scripts/qa_pre_owner_launcher.py private to trusted Linux custody. Use independently pinned supervisor bundles and distinct service identities. Use the authenticated grantDigest and a single persistent custody directory across restarts. Run qa_pre_owner_launcher_test.py only inside a disposable offline container.
Keep attestPreOwner on the authoritative Mycellios side only. verifyPreOwnerNow
uses a fresh signed challenge per operation. Never mount these capabilities or
copy bot rows into the isolated PRE account database.
Keep preOwnerSigner inside the isolated issuer behind the authenticated registry
channel. Pin its grant, validity and public keys independently. Pass a dedicated
signed registry reader to mountPreIdentity for isolated accounts. Deny mixed
sources and withdraw the listener when a live ownership check fails.
For isolated accounts pass registry with a pinned grantDigest and authenticated query to enrollmentOwner. Never mix it with Prisma or fall back on failure.
Use preAccountConfig with authenticated inventory IDs and the read-only PRE
owner registry. Never load Live rows or secrets for this check.
Prepare enrollment only in the private administrator process with authenticated
owner approval for the exact grant and independent issuer and reviewer key pins.
Use previewOwnerEnrollment for private read-only inspection of the canonical grant
on the same-origin GET /private/centinela-pre/preview in privatePreApprovalRouter.
Serve the confirmation page only at /private/centinela-pre/confirmar on that
private router. Require a fresh owner session for the document, preview and
decision. Do not embed the grant in HTML or retry an uncertain decision.
Never mount it on the public API or use a preview as a decision.
Keep approvePreEnrollment private to the PRE account service. Check the exact
same-origin decision and fresh owner session before querying the registry.
Recheck the session before consuming approval. Never forward session cookies.
Use privatePreApprovalRouter only on the isolated PRE account origin. Keep
retention separate from enrollment publication and out of Agent startup.
Keep the loopback PRE transport unmounted. Use separate signing processes and
check centinela-pre-transport.test.ts with ephemeral certificates only.
Use mountPreIdentity only from a private Linux PRE supervisor with authenticated
peer credentials, a fresh custody source and independent Stop. Keep it out of startup.

Only trusted Linux custody calls scripts/qa_pre_identity.py supervise with a
reviewed centinela-pre-process bundle, the retained receiver decision, one 0400
key file owned by each signer account, private persistent ledgers and a bounded
live reader. Credentials of a single root unit are not readable by the signers.
Use qa-agent-host-pre, qa-agent-issuer-pre and qa-mico-signer-pre separately.
The possession key represents the enrolled PRE Mico only. Stop the whole cgroup
of the unit. Run qa_pre_identity_test.py locally, CI does not. It covers the
signed statement, sender and expiry. Check supervision in a disposable container.

Mycellios confirms the Centinela owner itself through centinela-owner-origin.ts.
It is the only Centinela PRE route in the public API and stays unmounted without a
valid MYCELLIOS_CENTINELA_OWNER_KEY, a dedicated Ed25519 key. Require a session
under five minutes old, an exact same-origin decision and current ownership.
Sign only the grant digest, PRE nonce, loopback audience and times. Never add
account IDs, email, cookies or tokens to a proof, a URL query or a log.
In PRE accept it with privateOwnerProof, pin the public key independently and use
officialOwner for live checks. Never mix it with Prisma or the signed registry.
Check centinela-owner-origin.test.ts.

### Private daily summaries

Only an authenticated owner in their personal Space can link a saved private
routine to an OAuth MCP server. Keep consent bound to the server revision.
The worker checks ownership again and calls only the read-only, no-argument
`daily_summary_read` tool in a temporary session. Pass only today's validated
UTC aggregate to the private routine, never raw MCP content. No tool assignment
or API key is created. Verify routine-context and the private-source migration.

- Store trials use the isolated npm project in infra/store and com.mycellios.store.
  Keep it separate from apps/android signing and apps/mobile Expo. Follow its README
  for the packaged web build, Engine version, native generation, offline checks and
  unsigned outputs. Never expose the local Capacitor bridge to hosted Agent content.
