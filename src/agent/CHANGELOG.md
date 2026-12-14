# Changelog

Notable product changes in Mycellios. See GitHub Releases for tagged builds.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [0.104.5] - 2026-12-14

### Fixed

- Fixed a Windows packaging issue that could delay installer downloads when
  PowerShell lacked the file hashing command.
- Group the failed turns of several Micos into one "Needs you" row that clears them all
  with one click. Before, each Mico kept its own error row until you dismissed it.
- Stop listing a failed turn in "Needs you" after a day. Before, it stayed for three days.
- Retry a turn on its own when it fails before doing anything for a reason that clears by
  itself (a model provider outage, a native agent that crashed on start, a sandbox host error).
  It waits 2 minutes, then 10, 30 and 120, and only shows an error if every try fails. Before,
  the turn stopped and waited for you.
- When a Mico stops for good and nothing recovers it, your first Mico now looks into it, fixes
  what it safely can and tells you in its own chat what happened and what to do (sign in
  again, add backup models, turn on the PC). It does this once per Mico every 6 hours and
  never repeats an action that may already have run.

## [0.104.4] - 2026-12-14

### Security

- Signed Windows builds check that an update comes from the same publisher before
  offering a restart. Preview builds still require you to choose when to install.

## [0.104.3] - 2026-12-14

### Fixed

- Start a voice conversation from chat without connecting a voice provider on supported phones. Voice settings now put Start talking first and keep advanced options together.
- Wait for installed browser voices to load before playing the first reply.
- Choose a voice and language, hear a sample and check the microphone in Voice settings. On the web, start talking to the Mico in the open chat or opt in to Mycellios voice with Credits.

## [0.104.2] - 2026-12-14

### Fixed

- Fixed a problem that could make a contributing computer reinstall the same update or fall back to an older Python runtime after restarting.

## [0.104.1] - 2026-12-14

### Fixed

- Linux packages now preserve the original file permissions in the source archive while keeping the installed setup scripts executable.

## [0.104.0] - 2026-12-14

### Changed

- You can now build the distributed inference engine on its own. The Agent app has its own repository, and each desktop source download still includes both projects at the versions used for that release.

## [0.103.0] - 2026-12-13

### Added

- Self-hosters can now build Mycellios Agent from its own repository at https://github.com/Mycellios/agent. Existing installations keep their update and download links.

### Changed

- The Source code link in Help now opens Mycellios Agent on GitHub. Version history still opens the shared releases page.

### Fixed

- The Mycellios Engine quick start works again. Its local demo now signs in the simulated worker so the coordinator can accept the first request.

## [0.102.0] - 2026-12-13

### Added

- Settings → Micos → "Allow paid backups": turn it on and, when a Mico's model fails and the
  only way forward is a backup that bills you (pay per use or Credits) that you did not choose in
  Models, it keeps going without asking, and the reply says what it cost. This also lets
  routines and other turns that run without you switch models. Off by default, so your Mico
  still asks first; each Mico can follow the default or override it.

## [0.101.1] - 2026-12-13

### Fixed

- Docker used to list Mico computers under an old product name. New containers now show
  Mycellios Agent and the type of computer. Existing containers get the new name the next
  time they start, without interrupting a running session.
- The web app starts again when running Mycellios Agent from source. It could stop
  before opening the page because it could not load the computer name settings.

## [0.101.0] - 2026-12-13

### Added

- When your model fails and the only way to keep going is a backup that bills you (pay per use
  or Credits) and that you did not put in your backup list, your Mico now asks before using it:
  a card names the model and the cost, and the turn continues once you accept. Backups you
  already pay for, or that you chose in Settings → Models, still switch on their own.

### Fixed

- Leadflow decision alerts can reach your phone while Mycellios is open on another device.
- A message of yours that an update or a lost PC connection cut off now continues by itself: the
  Mico checks what already happened and finishes, without repeating anything, instead of leaving
  an error for you to retry.
- "Needs you" no longer lists a failed turn forever: after three days without an answer it stops
  asking for your attention, as failed work in other chats already did.

## [0.100.0] - 2026-12-13

### Added

- Settings → Models → Backup models has a "Suggest an order" button: it keeps your main model
  first, puts the models you already pay for before pay-per-use and Credits, and adds one model
  for each connection that has none yet.
- Models that your Mico is skipping because their provider failed (no balance, usage limit, too
  many requests, outage) are listed under "Resting for now", with a "Try again now" button.
- When several Micos stopped because of a model provider problem, "Needs you" shows one row
  that opens Settings → Models, instead of one error row for each.
- When Leadflow flags a LinkedIn conversation, you can let your Mico continue, reply yourself
  or pause automation from a private Mycellios conversation.

## [0.99.0] - 2026-12-13

### Added

- Settings → Models → Backup models now shows next to each model whether using it is Included in
  a plan you already pay for, billed Pay per use (API keys and balances) or paid with Credits, so
  you can order your backups knowing what each switch can cost.
- When a Mico continues on a backup model because the first one hit its limit or was not
  available, the reply now says so right under it, names the model it continued with, tells you
  when that model bills per use or uses your Credits, and offers "Set my backups" to open
  Settings → Models and choose your own order.
- When a Mico's turn fails because its model provider is out of balance or limit, rate limiting,
  unavailable or rejecting the key, the error now says a backup model can keep your Mico going
  and offers "Set my backups", which opens Settings → Models.
- When a Mico's model provider cannot answer (no balance or limit, rate limit, outage, rejected
  key) before the Mico has written anything, Mycellios now continues the turn on your next backup
  model from the server, even if your Desktop is an older version that cannot switch by itself.
  Each backup is tried once, and the reply says which model it continued with and what it costs.
- When your Mico's model provider runs out of balance or limit, or is down, Mycellios now
  remembers it for a while (hours for a balance, until the reset for a usage limit, minutes for
  an outage) and starts your next turns directly on your backup model instead of failing first.
  The model is tried again on its own once its rest is over.

### Fixed

- Scripts can start separate conversations with a Mico on an isolated computer. Retrying a request keeps its original conversation.

## [0.98.0] - 2026-12-13

### Added

- One list of API keys in Settings → API keys, with permissions you choose when you create a key.
  A key can call models with your credits, message one Mico, or manage that Mico's routines. The
  permissions cannot be widened later, so you can give a script only what it needs. Before, Mico
  scripts and routines each had their own tokens in a separate place on the Mico's panel.

### Changed

- Script and routine tokens you already created keep working and show in the same list, where you
  can revoke them. New ones are created as keys with the matching permission.

## [0.97.0] - 2026-12-13

### Added

- "Needs you" in the sidebar now lists every Mico with a failed turn in any of its chats (main
  chat, side conversations, routines and delegated tasks), with how many failed and a button that
  opens the failed chat. Before, a failure only showed inside that chat, so a stopped Mico could
  go unnoticed. The entry goes away when you dismiss the error, a later turn runs, or after three
  days.

## [0.96.0] - 2026-12-13

### Changed

- Issue routine tokens in Settings, API keys, next to your other keys. Pick the Mico a token manages there. Before, they were hidden inside each Mico's settings.

### Fixed

- A Mico whose OpenCode Go limit and balance are used up now continues on your backup models
  instead of stopping. Before, that refusal came labelled as an invalid request, so no backup
  was tried.

## [0.95.2] - 2026-12-12

### Fixed

- A Mico on OpenCode Go whose balance runs out now moves to your backup models instead of
  stopping on "reached its credit limit". Before, that refusal arrived as an authentication
  error and no backup was tried.

## [0.95.1] - 2026-12-12

### Fixed

- Micos' computers start again after an update. Before, a release that recreated the computer
  service kept the old container's hostname, the service could not find itself and every
  computer failed to start with "isolated Compose screens require a containerized supervisor".
- Codex Micos run again on computers with a recent Codex. Before, Codex 0.177 and later refused to
  start and the turn failed with "Native agent exited before completion (1)".

## [0.95.0] - 2026-12-12

### Security

- Always ask for a one-time approval before a connected tool publishes a social post. Before, "Always allow" and the automatic approval model could let it post without you seeing the text.

### Added

- Let a script or agent create and manage timed routines of a Mico with a routine token that you issue in the Mico's settings. You choose how many routines it may own, an optional name prefix, the shortest repeat, whether it may use change watches and when it expires. It only reaches the routines it created, revoking it pauses them, and your own edits are never overwritten. It is off until a self-hoster sets `MYCELLIOS_MICO_ROUTINE_API_ENABLED=true`. `mycellios-cli routine` lists, applies, pauses, resumes and deletes them.

## [0.94.0] - 2026-12-12

### Added

- Open the video studio in a private chat with your Mico by typing `/video` or asking
  for an animation. Compare twelve animated styles in three formats and listen to
  three Spanish voices. Your connected computer can create the MP4 and attach it
  to the chat. Local rendering is free. Usual chat rates apply.
- Where available, you can check the price of an AI video separately in More settings.
  You choose the model and duration and approve the price in Credits before purchase.

### Changed

- Local animations use the full frame height for landscape illustrations and make
  room for longer titles and two lines of subtitles in every format.

### Fixed

- Download the computer image when it is missing. Before, the first computer after an update could fail with "no such image" until someone downloaded the image by hand.

## [0.93.3] - 2026-12-12

### Fixed

- Publish the 0.93.2 changes on the web. A deployment check rolled back 0.93.2 after it
  briefly reached the web.

## [0.93.2] - 2026-12-12

### Fixed

- A teammate that stops to ask you something no longer blocks the rest of the team. Before, its
  task kept the whole computer reserved while it waited for your answer, so other Micos stayed
  stuck on "Waiting for a shared resource" for hours. Now the reservation is released while it
  waits, and taken again when you answer.

## [0.93.1] - 2026-12-11

### Fixed

- Publish the 0.93.0 changes on the web, including automatic model backups. A deployment
  safeguard stopped 0.92.0 and 0.93.0 before they reached the web.
- A Mico on your PC now shows its answer as soon as it has finished, instead of after
  copying that PC's workspace to the server. Before, a turn that used the terminal on a PC with
  a large folder could keep showing "working" for several minutes after the model was done, and
  replies sent to WhatsApp or Telegram waited just as long. The copy now runs in the background.
- When a Mico asked several teammates for help one by one, it wrote a full report each time one answered. Now it stays quiet until the last answer arrives, unless the partial result is useful by itself, and it no longer says work is done before a teammate confirms it.

## [0.93.0] - 2026-12-11

### Added

- A globe icon in the left rail opens the live network stats inside the app.
- Private, cookie-free visit counts and daily machine connection history for operators.

### Changed

- Network statistics history is now kept permanently instead of being trimmed after 90 days.
- Automatic backups now go through all your connected providers: first the backups saved in
  Models, then one model of each of your other connections, one after another, until one works.

### Fixed

- When a Mico's model is unavailable, it now moves on to the next backup model by itself
  instead of stopping to ask "Continue with backup". Daily routines no longer pile up waiting
  for an answer. You can still turn this off in Settings → Micos → Switch models automatically.
- After a usage limit (for example ChatGPT's), a Mico skips backups on the same account, which
  would be refused too, and goes straight to a backup from another provider.
- A backup that is out of credits no longer ends the turn with an error: the Mico moves on to
  the next one.

## [0.92.0] - 2026-12-11

### Added

- Connect your own Composio account in Integrations, with Composio's sign-in or a personal `ck_` key, so
  its apps and credits are yours instead of shared.
- Add Postiz, Typefully, Buffer, Blotato, TryPost, BulkPublish, Metricool and Restream to Integrations, each with
  its own sign-in, to publish on social networks from your account.
- Reply to a post on x.com from the Mycellios Chrome extension: mention `@mycellios` in your reply and the post
  goes to your X Mico, with its own conversation. The extension only reads the page, never posts for you, and
  does not use the X API.
- Add an X Mico template and an X page in Integrations with a two-step setup (allow x.com in the extension, then
  add the Mico).
- Replies you send while Mycellios is unreachable wait in the extension and are retried, with a notification if
  one arrives late or cannot be delivered.
- Each person now has their own X Mico: the extension reports "not ready" until that Mico has a model, and the Mico
  no longer opens with a welcome question.
- Connecting Composio is now one click: "Sign in with Composio" is the main action and the key is tucked under
  "Use an API key instead". The dialog explains in plain words how Composio works, where to find a `ck_` key and
  what Composio receives, and offers example requests that open a new chat with the text ready to send.
- Integrations can now show a short guide with how it works, common questions and official sources, and the social
  posting apps include one.
- Every built-in app in Integrations now has its own page, whether or not it is connected: what it does, example
  requests, how it is connected with Sign in again / Change key, a guide with common questions and sources, and a
  confirmed Disconnect. Connecting an app never gives a Mico access to it; the page links to where you choose.
- Connect several accounts of the same app (up to 5), name them, sign in again or disconnect each one, and choose
  which Micos may use each account right on the app's page.
- App pages now show the website, privacy policy and terms of Composio and the posting apps, and apps that are not
  connected yet can also be opened to read about them before connecting.
- Each of these apps has a public guide at mycellios.com/integrations with its server address, steps, common questions
  and an Open in Mycellios button that takes you to its page.
- The new Composio, X and posting-app texts are translated into every language of Agent.
- Micos can record a product demo video of a public website with `make_demo_video`, paid in
  Credits. The price card shows the most it can cost before anything is recorded, and you are
  only charged for the seconds actually rendered. Failed or refused recordings are free.
- Demo Studio, a new app in Hifa Store, turns a public website into a demo video. Write the scenes
  and captions, see the most it can cost in Credits, then record and download the MP4. You are only
  charged for the seconds actually recorded, and failed recordings are free.
- Demo Studio and the demo-video approval card are now translated into every supported language.
- Calls and voice conversations can show your words as you speak and answer sooner. This
  needs the server's live transcription and a Google Gemini key connected in Settings →
  Voice.
- Hifa Store apps can now record narrated demo videos of a public website with the new `video` permission. Mycellios shows the price for every recording and asks you to confirm, and it is paid from your own Credits. An app can no longer start a paid recording by itself.
- Demo Studio is now a regular Hifa Store app published by its owner instead of a built-in page, so it appears in the Hifa Store like any other app. Where it was visible before, the owner publishes it once and shares it with the Space (see the setup notes).
- Your Micos can list, read, message and start your T3 Code threads on a headless Linux server.
  An administrator turns it on for one system user with `mycellios-server t3 on --user <name>`
  after enabling the `mycellios-t3-bridge@<name>.socket` unit. Only Micos of the account signed in
  to that server can use it; shared Spaces and messaging channels never get these tools.
- Settings now lists Chat apps next to Micos, so WhatsApp, Telegram, Slack and Discord are
  one click away instead of inside Profile. Searching settings for "whatsapp" finds it too.
- Turn on "T3 Code on this PC" in Settings → Computer to let your own Micos list and read your T3 Code threads,
  send them messages and start new ones. It appears when T3 Code is installed, asks for confirmation, and only
  the account signed in when you turned it on can use it.
- Search works like a command palette: the sidebar search field (or Cmd/Ctrl+K) opens one window that finds Micos, groups, messages, files, routines, actions and settings, grouped by kind with counts. Tab switches between kinds, Cmd/Ctrl+1–9 opens a result, files and routines list without typing, and long lists of messages or files load more as you scroll. Messages show who wrote them and when.
- When a Mico sends a message to one of your T3 Code threads or starts one, it tells you in the same chat once
  that thread finishes or needs an answer, and announces it during a call. It checks for up to two hours.
- Integrations now has its own icon at the bottom of the left rail.

### Changed

- The shared Composio account is no longer available. X and every other app that used it now ask you to connect your
  own Composio account in Integrations (Reconnect with your own Composio), and X can also be used through the Chrome
  extension. Your existing connections are kept and nothing is deleted, but their tools stay off until you reconnect.
- The built-in Demo Studio card and page are removed; the `VITE_MYCELLIOS_DEMO_STUDIO` setting no longer does anything. Operators turn on recording for apps with `MYCELLIOS_HOSTED_WEB_VIDEO_ENABLED=true`, in addition to the existing demo-video and Credit media settings.
- The Credits area in the sidebar is cleaner: a light, borderless card with a coin badge with your balance that opens with a smooth animation and shows two more decimals when open (hover the balance for
  the exact amount). Invite friends now has its own gift button in the left icon bar.
- The sidebar search field uses the same warm tone as the rest of the sidebar in light mode.
- Text fields have the same clean background as dropdowns instead of a grey fill.
- Space headers in the sidebar no longer show a padlock that suggested every folder was private.
- Compact now and Reset context moved from the message box to the chat tools menu (top right), so the box stays clean; the context ring still appears when a conversation fills up.
- The model picker is wider and taller, so full model names fit.
- Conversations sit in a narrower centered column, so your messages and the Mico's replies stay closer together on wide screens.
- Spaces are out of the way: the space switcher and New private space are gone from the sidebar (it only appears for spaces other people share with you), and MCP servers have their own entry in Settings.
- The actions and arrow on sidebar space headers only appear when you hover the header.
- Times in the Mico list are smaller and use the 24-hour clock.
- The sidebar has no collapse button: drag its edge to resize it, drag it all the way in to collapse it, or click the edge to collapse or expand it.
- Search and Create sit at the top of the sidebar as two round buttons, next to back and forward, leaving more room for your Micos.
- Integrations is cleaner: X shows one compact card with its status and only the next step, and Tailscale is hidden when the server does not offer it.
- The Marketplace top bar is clearer: a visible "Back to chat" on the left, the title beside it and a small icon to hide the side menu.
- The network page is now the single Stats page: a live globe that marks each connected machine in its approximate country (yellow when connected, green while running inference), plus models in service and every node.

### Fixed

- Demo Studio turns on together with the other Credit media apps, without also enabling the
  wallet video editor.
- New computers start from the image published with the running release, so updating Mycellios also updates the computers it starts.
- The model picker shows full model names again: the small-context warning is now a small icon
  (hover it for the explanation) instead of a label that covered the name.

## [0.91.0] - 2026-12-11

### Added

- Connect your own WhatsApp agent to a Mico in Settings → Messaging. Paste the agent's API
  key once, then write to the agent in WhatsApp: your first message links your number to that
  Mico, and it answers there with text and files. Only you can write to the agent, and
  WhatsApp does not end-to-end encrypt its messages, so Meta can read them and Mycellios keeps
  them in the Mico's conversation. One Mico can have one WhatsApp agent, and each account can
  connect up to five.

### Fixed

- Free the network of a stopped computer, so new computers keep starting. Before, stopped
  computers kept their networks until the host ran out of Docker address pools and new
  computers failed to start.

### Messaging upgrade notes

- WhatsApp agent connections are off until the server sets `WHATSAPP_AGENT_INSTALLS_ENABLED=true`
  on both the API and the worker. No public URL is needed. Apply the additive
  `20261211120000_whatsapp_agent_poll_cursor` migration (one empty column) before the new
  release; the previous release ignores it.

## [0.90.0] - 2026-12-10

### Added

- Add headless Linux server mode so you can run Micos and their local tools on a Debian 13 or
  Ubuntu 24.04+ VPS without a screen or Electron. Generate a one-time install command from
  **Settings > Computer use > Your PCs**, manage the server with `mycellios-server`, and revoke
  its access from Settings at any time.

### Fixed

- Publish Android installers that share the Desktop version (`0.89.1`) instead of rejecting
  them, so the download page receives new releases again.
- Keep the web update notice above the conversation on mobile so it leaves the message field accessible, and show a clear status while the app refreshes.
- Keep the thinking label and the Credits line aligned in the conversation header and model picker.
- Rebuild the computer image automatically when a deploy or disk cleanup removes it, so a running supervisor can provision computers again without a restart.
- Keep the conversation header and composer in place when jumping to the last message.

## [0.89.1] - 2026-12-09

### Fixed

- Android now shows the same version number as Desktop.

## [0.89.0] - 2026-12-09

### Added

- Choose how approvals work in each conversation from the composer's + menu: keep the default, ask first, let Auto review, or never ask. "Always allow" can now cover a whole connected app, and a site rule also covers its subdomains.

## [0.88.0] - 2026-12-09

### Added

- Switch models automatically for all your Micos at once: when a provider runs out of usage, each Mico continues on the backups saved in Models. Turn it on once in the Mico settings; each Mico can still inherit it, turn it off, or keep its own choice.
- Choose which PC new Micos use from a Mico's PC settings; with several PCs you are asked once.
- Suggest the next message in group chats and on phones, with the Mico's own model when the chat model cannot be sampled.
- Native Codex, Claude Code and OpenCode chats suggest a next message without a separate server model.
- Hold a message in the web chat on a phone to open its actions, now including **Select
  text**, **Copy request ID** and **Mark as unread**.
- The message menu also offers **Select text** and **Copy request ID** on desktop.

### Fixed

- Mico localizes the labels of delegated reports even when the reply contains only the requested fields.
- Explain a failed conversation in plain language, keep the technical diagnostic folded under Details, and offer the computer settings when the turn needs its PC.
- Keep the Desktop update notice short, and retry the downloaded installer after a failed install or a full disk.
- Run a new Mico on your default PC when several of your PCs are online, instead of failing because it has no PC chosen yet.
- When a Mico's PC is off, your message waits and is sent once that PC is back on, instead of failing; in Desktop, "Connect this PC" fixes a PC that is not connected yet.
- The first message from Desktop connects this PC even when the app opened on its start page.
- A next-message suggestion no longer holds a server-side turn open until the sample finishes.
- Open the guest chat at the top so the introductory notice is visible on phones.
- Show Mycellios as the installed app name on the web, Windows and macOS.
- Copying a message works when the browser does not expose the async clipboard API.
- Holding a message on Android opens the message actions instead of the system
  text-selection menu.

## [0.87.0] - 2026-12-08

### Changed

- The Spanish Ximena voice pilot can use an eligible Intel Iris Xe node with owner-approved shared memory.

## [0.86.0] - 2026-12-08

### Added

- Animate an attached PNG as the first frame of a short HappyWan video when the managed image-to-video model is enabled.

### Fixed

- Mico now writes headings and labels in the language of the reply when summarizing delegated work.

## [0.85.0] - 2026-12-08

### Added

- Add a Spanish network voice pilot with Ximena and keep Kokoro available while the new voice is warming up.

## [0.84.2] - 2026-12-08

### Fixed

- Micos follow the language of your message across delegated work and avoid repeating generic completion lines in the final reply.
- Self-hosted installs start the sandbox supervisor and the Mico worker with the published images and installer configuration.
- Choose a 10-second HappyWan video when the balance cannot cover a 30-second clip.
- Show Mycellios as the installed app name on the web, Windows and macOS.

## [0.84.1] - 2026-12-08

### Fixed

- Keep the local executor available while Mycellios Desktop restores its background connection at startup.
- Show subscription usage as slim meters and keep reply activity folded until it needs attention. Prioritize pending work when the panel opens.
- Micos on a PC can generate video with Mycellios Credits while keeping image generation on that PC.

## [0.84.0] - 2026-12-08

### Added

- Mico Videos supports 30-second vertical HappyWan videos when enabled by Mycellios.

## [0.83.1] - 2026-12-08

### Fixed

- Show the actual quoted Credit price in Workflows before generating a video.

## [0.83.0] - 2026-12-08

### Changed

- Answer a Mico’s questions from the chat composer. When it asks several questions, the composer advances through them and resumes the Mico after the last answer.

### Fixed

- Micos check delegated documents before reporting a review, try to recover missing copies, and keep routine coordination out of chat.
- Open-ended questions now show a direct answer field. Micos are guided to ask only for input that will let them continue.

## [0.82.0] - 2026-12-08

### Changed

- Network dictation prefers Nano when a qualified replica is online.

### Fixed

- Let Mico Scripts upload native attachments with a checksum and reference them in messages. Only the script credential that uploaded a file can attach it to a script message.
- The chat groups Mico updates and their activity into fewer rows. Completed activity shows how many steps ran and opens in a bottom sheet on mobile. Routine failures remain visible in folded groups.
- Scroll the agent sidebar to the chat opened from search, so the selected Mico is the one shown instead of leaving the list at the top.

## [0.81.2] - 2026-12-08

### Fixed

- Keep web notifications working inside Mycellios when the browser's background push service is unsupported. The app stops retrying that subscription automatically and still lets you try again from settings.

## [0.81.1] - 2026-12-07

### Fixed

- The web Agent retries temporary model congestion automatically and shows the retry in the same chat turn.

## [0.81.0] - 2026-12-07

### Added

- Let explicitly authorized CapFlux integrations attach verified review images to Mico Script messages.
- Add a Video step to Workflows. Choose an available model and duration, review the live Credit quote, and open the generated clip from the workflow.
- Network dictation can use a qualified Nano replica with automatic Spanish and English detection.

### Fixed

- Return a USD cost receipt for completed Mico Script runs when their usage has a complete price, with an indication of whether the amount is estimated.

## [0.80.0] - 2026-12-07

### Added

- Added Cohere Transcribe 2 Nano for local dictation on Windows x64. Automatic dictation prefers it after checking GPU transcription on this computer.

### Fixed

- Keep live terminal commands and output under Technical details so the chat activity stays readable.
- Accept a Desktop update while it downloads and keep working until the app can restart safely. Micos direct Desktop update requests to the built-in updater.
- Micos retry temporary model congestion automatically and show the retry in the same turn.

## [0.79.2] - 2026-12-07

### Fixed

- Keep “Update and restart” queued if a newer installer arrives while Desktop waits for Micos or saved work. Check readiness again before starting the replacement installer.

## [0.79.1] - 2026-12-07

### Fixed

- Self-hosted servers no longer send an error report each time a Mico stops before finishing a task. The turn still shows that it stopped, and the server logs it as a warning.

## [0.79.0] - 2026-12-07

### Added

- Snow falls over the chat box from December 1 to January 6, with a snow bank on its edge and frosted corners. It stays still when your device asks for reduced motion.

## [0.78.4] - 2026-12-07

### Fixed

- Desktop updates wait for active Mico work to finish before restarting. To install immediately, choose Restart now in update settings.

## [0.78.3] - 2026-12-07

### Fixed

- Agent web now shows when all replies have arrived, reports pending delegated work separately, and explains routine blockers without suggesting an unrelated model change.

## [0.78.2] - 2026-12-06

### Fixed

- Chat shows when all replies have arrived and labels delegated work by its current state. Routine blockers appear once, with model changes suggested only for model-related errors.

## [0.78.1] - 2026-12-06

### Fixed

- Work delegated to a Mico whose PC is away no longer blocks the rest of your delegated work. Before, one task waiting for its PC could hold up every other Mico's tasks for days.
- Delegated tasks on different computers now run at the same time. Tasks that use the same computer, browser or folder still take turns, and when a PC comes back two of its waiting tasks no longer start together.
- Keep other delegated work moving when a Mico is waiting for its PC before starting. The waiting task keeps its place and checks for conflicting work when its PC returns.
- Show why delegated work is waiting and reserve the ten-minute warning for tasks without a known hold.
- On phones the chat header is a clean bar with a centered Mico name and one round "more" button, the model picker moved into that menu, and the conversation row under the header is gone (conversations stay in the same menu).
- On phones the chat list shows round buttons on top and the Space as a large title, and the message box is a borderless card with 16 px text and larger icons.

## [0.78.0] - 2026-12-06

### Added

- A voice conversation keeps going while you move around the app, and on Desktop a small floating pill shows it above other apps, with mute, hang up and a way back. Drag it anywhere.
- Live voice can be paid with Credits at OpenAI's list price, up to 15 minutes per call, once the server enables it.

### Fixed

- Voice conversations start listening at once, fold into one card in the chat and answer sooner.
- Local transcription errors are explained in plain words.

## [0.77.0] - 2026-12-06

### Changed

- While a Mico works, its status line now says what it is doing, such as "Assigning a task to another Mico", "Sending a message to Marketing", "Checking the delegated work", "Searching the web" or "Using Gmail", instead of a general phrase. It never shows commands, paths, links or message text, and it no longer shows playful phrases.
- With the natural reply style, the Mico's latest finished note now shows under its status while it works, so you can follow its progress without opening the activity.
- After two minutes without news, the status shows when the Mico last did something. After five minutes it names the last step instead of only waiting for an update.
- When a Mico hands part of your request to another Mico, it now tells you once who is doing what and that it will report back, instead of going quiet.
- A Mico coordinating several teammates can share a useful partial result as soon as one of them finishes, while the others keep working.
- Each finished assignment leaves a result card in your conversation with the teammate's answer or error and a link to its conversation.
- Micos finish the whole request before stopping, put failures, skipped parts and delays first, and say what they understood (and roughly how long a long job takes) before they start.
- Micos show their plan before a long task by default and start right away. To review a plan card with Start and Cancel first, choose a wait in Settings → Micos → Show a plan before long tasks.

### Fixed

- The status and steps of a turn started by another Mico's message now stay after you reload the chat or open it on your phone. Before, they disappeared until the turn ended.
- The final report after delegated work now always reaches you and sends a notification. Before, it could end with no message or a bare "done.", and the result arrived without an alert.
- A Mico that promises to report back later now sets up the follow-up or drops the promise. Before, it could promise an update that never came.
- After Mycellios cut a turn short (a tool loop, a failed compaction or a system stop), the next turn now checks what already ran instead of repeating it or blaming you for stopping it.
- A turn that shows no progress for 15 minutes (an hour inside one long step) now stops with a clear message and a notification. Before, it could look busy indefinitely.
- A turn you asked for that ended before replying (stopped, stuck or failed) now says so in the conversation. Before, your message just sat there without an answer.
- Recover Windows updates when the installer launcher fails before starting, then reopen Mycellios after installation.
- Show What's new automatically when the main workspace is ready, even if a hidden panel is still mounted.

## [0.76.0] - 2026-12-06

### Added

- Delegated work that has not started after 10 minutes opens "Waiting for replies" with a warning and a Cancel button, sends one notification and wakes the Mico that delegated it once.

### Changed

- "Waiting for replies" now shows the real state of delegated work: not started yet, waiting for its PC, working, waiting on other work or stopped. It never says a Mico is working before its turn starts, and the reply count no longer appears next to delegated work.
- Each delegated task shows its title, when it last moved and a link to its conversation. While it works, a live card shows how long it has run and its last three steps.

## [0.75.0] - 2026-12-06

### Changed

- The chat filter menu is cleaner: each option has an icon and a check, folders show their own name first and Clear filters sits beside Show.

### Fixed

- Show published release notes automatically after an update, including when several versions were skipped.
- Show the complete release history and upgrade instructions on the public changelog.

## [0.74.0] - 2026-12-06

### Changed

- Switch to another server from the server menu without leaving the app; if it does not answer you stay where you were and the app says why.
- Add a server from a small dialog inside the app instead of the full connection screen, which now offers a way back to the app.
- Refreshed workspace bar with Mycellios' own icons and a clearer selected page.
- Cleaner chat search and a more visible create button in the sidebar.
- The server menu shows the server in use first and opens others with one click.
- The context meter appears only once a conversation starts to fill up.
- The current workspace is marked in the workspace menu.

### Fixed

- Local servers no longer all look identical in the server menu, and earlier development ports are forgotten.
- The credits card arrow and the new conversation and list buttons point the expected way.

## [0.73.0] - 2026-12-06

### Changed

- The "What's new" window has a new look, with an icon and colour for each kind of change, and it fits on phone screens.

### Fixed

- Retry Windows updates with a normal console if the hidden PowerShell launcher cannot initialize.
- Prevent Windows updates from aborting while the previous app is closing.

## [0.72.0] - 2026-12-06

### Changed

- Show whether each Mico in "Waiting for replies" is queued, working, needs you, answered, failed or stopped, with a compact reply count.

### Fixed

- Simplify the conversation bar: the list opens with New conversation, then one list by activity with archived conversations folded, and the narrow switcher no longer repeats Main chat.
- Keep the title editor open when renaming a conversation from its menu.
- Center the credits card in the sidebar.

## [0.71.1] - 2026-12-06

### Fixed

- Keep a verified update ready to restart when a newer background download fails. Previously, the failure could replace the ready update.
- Show when Windows needs confirmation and keep cancelled updates ready to retry. Previously, waiting for confirmation could end with a generic update error.
- Keep the previous Mac app until the updated version opens its window. If the new app exits before startup is confirmed, restore the previous app.

## [0.71.0] - 2026-12-05

### Changed

- A Codex or Claude Code routine set to "Answer from the server", and a message sent with "Answer with the backup this time", now keep the Mico's PC as their computer while it is away: they answer with the backup model and wait for the PC at the first step that needs it, instead of running in a separate server workspace without the PC's files. The chat says so once.

## [0.70.0] - 2026-12-05

### Changed

- "Needs you" now lists an away PC when it has been gone longer than it usually is, the same moment as its "PC is away" notification, instead of always after a day.
- A message you send while a Mico works now joins its current turn by default, so the Mico reads it at its next step. Choose "After this task" to queue it instead. A Mico set to the queue in its own settings keeps it.
- Queued messages you sent one after another now start together in one turn, so the Mico reads all your corrections at once instead of answering each one separately.

### Fixed

- A Mico's turn that continued on the server after waiting for its PC now pauses again if the PC goes away before the next step that needs it, instead of failing that step. It continues from that step when the PC is back.

## [0.69.0] - 2026-12-05

### Added

- Settings → Computer now lists your PCs: whether each one is online, asleep, closed, installing an update or away and since when, the Micos that live on it and how much work waits for it.
- On Windows, Settings → Computer offers "Wake up for routines": while it is on, Mycellios Desktop wakes the PC from sleep a couple of minutes before a routine of its Micos and keeps it awake long enough to run it. It is off by default and needs wake timers allowed in the Windows power plan.
- On a Mac, "Wake up for routines" in Settings → Computer now wakes the Mac from sleep a couple of minutes before a routine of its Micos. Turning it on asks once for an administrator password; turning it off offers to remove that permission.

### Changed

- "Keep the computer awake" now also appears in Settings → Computer, and the routine editor of a This PC Mico offers it in Mycellios Desktop while it is off, so routines run on time instead of waiting for the PC to wake.
- Quitting Mycellios Desktop now asks first when this computer has routines due in the next 12 hours, since they wait until the app is open again; where a window closes, it offers to keep running in the background instead.
- Settings → Computer → Your PCs now shows when a Windows PC will next wake up for a routine, once "Wake up for routines" is on.

### Fixed

- Make the web update notice more compact, with a clearer Update button and expandable details.
- Keep titles clear of the iOS status bar and reduce rendering work when opening dialogs or switching conversations in the Home Screen app.
- Export hosted Agent API request traces to the configured OpenTelemetry collector so operators can follow a request from its error report to its server trace.

## [0.68.0] - 2026-12-05

### Changed

- Your messages to a This PC Mico on a cloud model now get an answer from the server while its PC is away, instead of failing or moving to a server workspace without the PC's files. The first step that needs the PC waits for it: the chat shows "Waiting for MAC; continues when it is back" with Stop, and messages you send meanwhile join that turn.
- Your messages to a This PC Mico that runs Codex, Claude Code or another program on your PC, or a model on your PC, now wait for that PC while it is away instead of failing or moving to a server workspace. The chat says "MAC is away. {Mico} will answer when it is back." and shows the message waiting; when the Mico has a backup model, "Answer with {model} this time" answers that one message on the server right away.
- Mycellios Desktop now tells the server why your PC goes offline: you quit it, it restarts to install an update, or the PC goes to sleep. The server keeps a short history of when each PC comes and goes, so it can later tell a planned restart from a PC that is really away.
- The "PC is away" notice now learns when each PC usually comes back. After it has seen a PC return at least seven times, it tells you two hours after the usual return instead of waiting a whole day. Restarting to install an update never counts as being away.

## [0.67.0] - 2026-12-05

### Added

- Routines and Mico messages of a This PC Mico on a cloud model now start on the server while its PC is away. The Mico does what does not need the PC first; the first step that needs the PC waits for it and continues from there when the PC is back, with a note on how long it waited.
- Suggest the next chat message with OpenCode and models that run on your computer.

### Fixed

- Reduce stutter when opening menus, conversations and Settings on phones.

## [0.66.1] - 2026-12-05

### Fixed

- Start the routines and Mico messages that waited for an away PC when the PC comes back. Before,
  they stayed waiting until the week ran out and were then skipped.

## [0.66.0] - 2026-12-05

### Added

- Routines now have "If the usage limit is reached". By default, when a plan's usage limit (such as Codex or Claude Code) stops a scheduled run before it answers, the run waits for the reset and runs again, and times due meanwhile join it. You can choose to skip that time instead. The routine's history shows runs waiting for the reset and times skipped at a limit.

### Fixed

- Work waiting until a later time, such as a usage limit's reset, is no longer reminded or stopped as stuck before that time.
- Give Codex more time to suggest your next message after its reply.

## [0.65.0] - 2026-12-05

### Added

- A routine of a Mico that works on your PC now has "If this Mico's PC is away": run once when it is back (the default), skip that time, or, for Micos that use Codex, Claude Code or another program on the PC, answer from the server. The routine's history shows runs waiting for the PC and times skipped while it was away.

### Changed

- Routines, webhooks and messages between Micos now wait for a This PC Mico's PC when it is asleep or closed, instead of failing or running on the server without its files. They start when the PC comes back, and a routine that missed several times while it waited runs once and opens its answer with what it missed. Work that waits a full week is skipped without a notification. Pausing or deleting a routine cancels its waiting run.
- A webhook routine keeps at most 50 events waiting for its Mico's PC; later events are skipped and listed in its history.
- A Mico that works on your PC now shows "Waiting for" with the PC's name and a count in the list of Micos while routines or messages wait for that PC to come back.
- "Needs you" lists a PC that has been away for a day only when work waits for it, now also when none of your PCs is online.
- When one of your PCs has been away for a day and routines or messages wait for it, you get one notification for that PC (with "If I'm needed" too). It opens the work that has waited longest and closes on its own when the PC comes back.

## [0.64.0] - 2026-12-05

### Added

- See a suggested next message after a reply on desktop and web. Compatible Codex and Claude sessions reuse their context for the suggestion. Press Tab to edit it as a draft or Escape to dismiss it. Conversation settings let you turn suggestions off.

### Changed

- "Needs you" now shows one row per PC instead of one row for each Mico on it. A PC appears only after a day without connecting, or when it never connected, so switching a PC off for the night no longer fills the list. The row says how many Micos depend on that PC and opens the choice to move them.

## [0.63.1] - 2026-12-05

### Fixed

- Show each provider brand once in the chat model picker. An info button explains the difference between using its models and running its program, and the program option shows where it runs.

## [0.63.0] - 2026-12-05

### Added

- Show Micos whose PC is offline in "Needs you" while another of your PCs is online. Before, you
  learned about them only when one of their turns failed. Open the row to move the Mico or turn that
  PC on. A Mico never moves to another PC by itself.
- Move every Mico waiting for the same offline PC at once from one Mico's computer settings.

### Fixed

- Open the Mico's own PC choice from "Choose its PC" when its PC is offline. Before, the button
  opened the general computer settings, which cannot move a Mico.

## [0.62.0] - 2026-12-04

### Added

- A This PC Mico now stays on its own PC. Its computer settings show which PC it runs on, whether that PC is online, and let you move it to another of your PCs. Sending a message from another PC no longer moves it.

### Fixed

- Check available disk space before restarting to install a Mac update, and clear cached Mac installers older than the running version.
- Moving or reinstalling Mycellios Desktop (for example on a Mac) no longer makes your Micos lose their PC.
- When a Mico's PC is off while another of your PCs is on, the error now says so and points to the move in its computer settings.

## [0.61.3] - 2026-12-04

### Fixed

- Clarify the sign-in verification error and explain that Desktop can be updated without signing in.

## [0.61.2] - 2026-12-04

### Fixed

- Check for Desktop updates from the sign-in screen. A downloaded update can now restart Desktop from that screen even when sign-in is blocked.

## [0.61.1] - 2026-12-04

### Fixed

- If sign-in stops after accepting an email code, you can retry without requesting another code or start a new sign-in.
- A PC that has lost its connection stops appearing available for new Mico turns when its last contact expires. Sending another turn used to keep the stale connection alive and make the chat wait for a PC that could no longer pick it up.

## [0.61.0] - 2026-12-04

### Added

- In the Chrome extension, choose under Appearance whether the side panel follows every tab of
  the window (as before) or stays with the current tab. Chrome remembers the choice.
- In your own chats, a Mico can now answer a quick "thanks", laugh or celebration with an
  emoji reaction on your message instead of a separate reply. It does this only now and then,
  and always answers questions, requests and work normally.
- Settings › Micos has Instructions for all Micos: one text, such as the language to reply in
  or a habit like planning first, that every Mico follows in all your conversations. A Mico's
  own instructions win when the two conflict.
- Self-hosters can turn sign-in attempt limits on with `AUTH_RATE_LIMIT_ENABLED=true` on a server
  that does not run with `NODE_ENV=production`. Before, the limits were only on in production mode.
- Desktop: press Ctrl+Shift+Space (Command+Shift+Space on macOS) in any app, or choose Quick
  Ask in the app menu, to ask a Mico a question from a small prompt. The question goes to the
  Mico open in the main window, otherwise a pinned one, and its answer appears in that Mico's
  chat.

### Changed

- Attach any file within the existing size and count limits in chat, Tasks, workflows and
  Private Micos. You can also share files from Android or Chrome into chat. Excel workbooks
  retain their `.xlsx` format, other files reach the Mico's computer with their own extension,
  and files without a preview appear as downloadable file cards.
- Coordinated releases use one version and source commit for Mycellios web and Desktop downloads.
- A message you send now glides from the text box to its place in the chat, and new replies
  ease in. Both stay still when your device asks for reduced motion.

### Fixed

- Desktop now stops waiting for a silent local executor when the recovery window expires.
- On phones, opening a Settings section moves keyboard focus to its title, and Back returns focus to its list entry.
- In Auto, when automatic review cannot check a new web source (the reviewer is unavailable or times out), the Mico skips that source, says so in its reply and keeps working with the sources it can read. Before, the turn stopped to ask for approval. Sources that the reviewer flags, that a rule requires approving or that need approval outside your own chat still ask you.
- Voice conversations now read replies with the local or device voice of the dictation language chosen in Voice settings. Before, a reply in that language could be read with a voice for the interface or browser language.
- Mycellios dictation no longer sends a recording to the network if it was turned off for the account while the recording was being prepared.
- When a Mico cannot find a file, it says which computer and folder it searched instead of guessing.
- A disconnected PC shows its own message with a shortcut to the Mico's computer settings, separate from a missing file.
- When asked to edit an Excel workbook or an online spreadsheet, Micos save the changes with an authorized tool, check them afterward and explain any missing access.
- OpenCode usage-limit errors now end the chat turn with a usage-limit message instead of leaving it waiting.
- Prepare recent messages for conversations that show a pending request in the main chat so they can display as soon as you open them.
- Start preparing the last visited open conversation before the conversation list arrives.
- Show the most recent messages first when switching to a long conversation.
- On Desktop, show the last messages of a recently visited conversation from encrypted local text while its history loads.
- Remote chats stay on the PC chosen for the Mico. Before, a different computer took the chat when it was the only one online.
- A Team or This PC Mico without a chosen PC now runs on the one known PC for that mode. Before, it asked which PC to use.
- A computer that is not linked to your account now shows a link to manage its linking. Before, the sidebar showed a contribution error.
- On a Mac, Micos keep web projects in a named folder, give you its path and open a requested local preview in your default browser. Before, the files and the preview could end up in an unexpected place.
- A side conversation sends a message once and clears a draft already sent from the chat. Before, a quick second submit could send it twice.
- When a Mico stops before it finishes a task, the chat shows a quieter notice with a
  button that writes a follow-up you can edit before sending. Before, it offered to change
  the model or replay the whole run, which could repeat actions the Mico had already done.
- The chat keeps following new replies while they grow or earlier messages load, and stops
  following as soon as you scroll up to read.

## [0.60.0] - 2026-12-03

### Added

- Start a saved workflow by name in a Mico chat, open its execution, and get the outcome back in the original conversation.
- Export and import workflows with their files and images. Imported workflows start paused so you can choose the Micos and Slack channels in the destination Space before running them.
- Send a workflow Output to an approved Slack or Telegram chat, including from manual and scheduled runs.

### Changed

- Make Settings easier to use on phones: they open on the list of sections, then show one
  section at a time with a Back button, sliding in and out like the phone's own settings.
  Before, the sections were a strip that scrolled sideways above each page.
- Redesign notification settings. A headline says whether this device shows alerts and holds
  its switch, the options that depend on it fold away while it is off, the alert level shows
  icons and explains each choice, and each Mico's alert level and task alerts share one row.
  The animations stop when the system asks to reduce motion.

### Fixed

- Show separate reply and failure counts when teammate requests finish with errors. Before,
  failed teammates were counted as replies in.
- After a failed step, a Mico tries another authorized route and finishes the work that does not depend on it before
  reporting a blocker. Chats that already exist get the updated guidance on their next turn.
- Give the mobile chat composer larger text and a full-width writing area above its controls.
- Make mobile chat messages easier to read with larger text and tighter spacing between consecutive bubbles.
- Enlarge mobile chat search and question controls, and make settings navigation and dialog close buttons easier to use.
- Keep the Marketplace return-to-chat action visible on narrow phones.
- Show up to two lines of an attachment filename in mobile chat.
- Keep the web update notice in progress while Mycellios reloads, including when an automatic
  update check was already running.
- Claude Code can reconnect to the Mycellios tool bridge before the next turn when a retained session loses its connection.
- Micos with automatic backup enabled keep using the configured backup for new eligible turns until the provider's confirmed quota reset. If a task can safely wait on the same model, it resumes once with its completed work intact.
- Keep a running PC task connected to its original result when the Desktop executor briefly loses its local connection.

## [0.59.1] - 2026-12-03

### Fixed

- Clarify uncertain chat sends and link to the original message when the outcome of a task on your PC cannot be confirmed.
- Fix a hang when closing a Desktop window after renderer navigation.

## [0.59.0] - 2026-12-03

### Changed

- Make the email sign-in page clearer: the human check appears only when it needs you and
  fills the form's width, a failed check explains what to do with a small Retry instead of a
  second large button, and the six-digit code field is larger and easier to read.

### Fixed

- Private Mico chats use the latest continuation instructions as delegated results arrive, so the final result can close the request.
- Sign in with email in Desktop again. Before, the human verification on the sign-in page
  always failed inside Desktop, so the code could never be sent.

## [0.58.0] - 2026-12-03

### Changed

- Micos can assign independent checks together and continue in the same chat as results arrive. A failed assignment can be investigated while other Micos finish their work.

### Fixed

- Mico checks that it saved a requested wait or reminder before ending its reply with a promise to return later.
- Rename and remove projects from the sidebar while keeping their conversations and files.
- Refresh available Mycellios network models in the chat picker while the network recovers.
- Micos finish the original chat when another delegated reply arrives while a previous reply is being processed.
- Wait for the computer screen to show its first picture, and retry a connection that fails without restarting the computer or interrupting its task.

## [0.57.1] - 2026-12-03

### Fixed

- Keep small-context chat models usable by paging tool schemas that exceed the space available after the current prompt and response budget.
- Fold the sidebar contribution controls by default and move contribution engine updates to Settings.
- Micos can switch to a configured backup model automatically when enabled. Skipping a backup prompt closes the waiting turn.
- Android keeps unread alerts when you leave the app, clears reply alerts when you read their chat, and groups conversations from the same Mico in your notifications.

## [0.57.0] - 2026-12-03

### Changed

- Mycellios now follows your device’s light or dark appearance by default and keeps your saved theme choice.

### Fixed

- Keep the selected settings section open after reloading the app or reopening its link.
- Show one list of signed-in devices in Profile, with the current session protected from disconnection.
- Keep the entire settings panel on screen at larger interface sizes.
- Desktop settings warn before an idle restart applies a downloaded update or opens the system installer.

## [0.56.2] - 2026-12-03

### Fixed

- “If I’m needed” shows questions, approvals and blockers that need your help. The notification settings show which Micos follow the server and let you pause alerts on the current device.
- Mycellios Desktop reconnects your PC automatically if the local Mico executor stops responding. It waits for the executor to come back before accepting more work.

## [0.56.1] - 2026-12-03

### Fixed

- Mico voice calls follow the selected dictation language for replies, even when the interface is in another language.
- In calls with Kokoro through AntSeed, Mico prepares the next sentence while the current one plays, reducing pauses in spoken replies.

## [0.56.0] - 2026-12-02

### Added

- Choose Kokoro through AntSeed for spoken replies in Spanish or English. In supported calls, Mico prepares the first complete sentence while the rest of the reply arrives and plays it once the saved reply confirms it.

### Fixed

- Added a visible email label and explained how the sign-in code is delivered.
- Close the Dock and floating Mico windows when quitting Desktop so delayed updates cannot reopen them or leave Desktop processes running.

## [0.55.0] - 2026-12-02

### Added

- Android can lock Mycellios when you leave the app and use the phone's screen lock to reopen it.

## [0.54.0] - 2026-12-02

### Added

- Start signed routines from new Gmail messages delivered through Composio.
- A mention from your linked Slack account can start a workflow in a channel you choose. Output steps reply in the same Slack thread.
- View the main screen of a paired Windows PC from a Mico’s computer panel. Confirm screen sharing and keyboard and mouse control separately in Desktop.

### Changed

- Make mobile chat navigation more compact and open Mico settings at full width.
- Label pending computer handoffs with the action to take control.

### Fixed

- A queued message shows one send action. Add it to the current turn when the Mico can take it, or send it next when it cannot.
- Keep message actions within Desktop chat panels. Narrow panels put reactions and replies in one menu beside each bubble.
- Make mobile plan approvals easier to scan, with a full-width Start button and collapsible details for long plans.
- Make message search and pinned messages accessible from Chat tools on narrow mobile screens.
- Show a clear local computer view with a way back to chat, and hide screen control when the local session has no live preview.

## [0.53.1] - 2026-12-02

### Fixed

- Keep pending questions compact in the sidebar so projects stay visible, and clarify which plus button adds a project or opens a conversation.
- Fix Desktop update prompts that could remain stuck waiting when a dialog was hidden or closed.

## [0.53.0] - 2026-12-02

### Changed

- Natural chat replies keep the answer, files and approvals visible while grouping plans, tool steps and Mico updates under Activity. On phones, tap the running status to open the activity panel.

## [0.52.0] - 2026-12-01

### Added

- Ask Mico to review a connected Gmail support inbox, draft replies in chat, and flag threads that need attention. Gmail sends now require one-time review of the outgoing request.
- Micos can review configured routine triggers and create signed webhook routines for email replies and paid Stripe invoices with a separately configured relay.

### Fixed

- Keep network voice available through native Kokoro when the managed Kokoro offer is absent.
- Let the person who started a chat approve spending Credits on its image and video requests.
- Micos can apply small Git patches and send multiline JavaScript through the Windows Desktop terminal. Failed commands show their exit status and output.
- Desktop accepts Git Bash project paths and keeps longer coding sessions connected while retaining callback replay protection.
- Hosted draft editing tools stay available when the model uses a reduced tool catalog.
- Offer a retry when human verification stalls, expires, or cannot run during sign-in.

## [0.51.0] - 2026-12-01

### Added

- Create shared channels with people from a Space and a Mico. Comment, ask the Mico and see replies together without refreshing.
- Generate short videos with AntSeed in Agent and review the maximum Credit cost before approving.
- Use Kokoro as an optional voice for Mico calls in Spanish or English, with a cost limit for each spoken clip.

### Fixed

- Mico now checks only the unfinished tasks from your current request before summarizing its findings. Before, work started for a different request could also be counted as pending.
- Mico posts one combined answer after the tasks from your request finish. Previously, two tasks finishing close together could produce two summaries in the main chat.
- Replies typed in the chat composer now appear once when they answer a Mico question. You can still open the original question from the conversation.
- Let owners and guests get replies from Mycellios Free in shared channels while keeping existing access and Credit limits.
- Apply spoken corrections to an active Mico response before reading the final answer aloud.
- Windows shows a Mycellios notification-area icon with Open and Quit when Desktop stays in the background. Closing a busy window can keep work running for that session. Quit stops the contribution service and releases local compute, with a Windows permission prompt when required.

## [0.50.1] - 2026-11-30

### Fixed

- When Claude Code runs out of usage before starting work, Mycellios can ask you to continue the same turn with a configured backup model.

## [0.50.0] - 2026-11-30

### Security

- Allow anyone to create a Mycellios account without an invitation, with email confirmation and Turnstile verification.

### Added

- Micos ask before switching to a backup model, show the selected model in chat, and continue the same turn with the results of tools that already ran.
- Sign in or create your Mycellios account with a six-digit code sent to your email when email-code access is enabled.

### Fixed

- Saved DeepSeek and Gemini selections keep their published context limits when AntSeed changes the spelling of a known model ID.
- Continue a fresh turn with a configured backup model when the selected native provider needs you to sign in.
- Micos continue a task when their reply promises to carry on and reports a partial count.
- Let Micos use paired AntSeed models whose gateways omit the context window, while respecting any limit the gateway reports.
- When you ask a Mico to run tool calls one at a time, it waits for each call to finish before starting the next.
- Use a configured backup when Claude Code reports sign-out outside its final result.
- Show the email confirmation message after a successful registration when the identity service returns the account without a session.
- Backup models preserve image and screen capabilities when possible. A text-only backup can still continue a text turn when no suitable vision backup is available.
- Recheck unfinished private work in Pi, Codex CLI, Claude Code, and OpenCode so Micos can continue a partial answer automatically.

## [0.49.0] - 2026-11-29

### Added

- Connect an AntSeed Desktop gateway from Mycellios web with its gateway key. Discover text models on your paired computer and use them in a Mico on that computer.

### Fixed

- Provider setup puts the server URL and API key first. AntSeed suggests the local gateway in the local app and keeps optional headers and model tuning in Advanced settings.
- AntSeed fills model limits, image input, and reasoning from the gateway catalog when available.
- Hosted app images can keep using object storage as the access credential renews, without restarting Agent.
- Hosted AntSeed setup can prefill the gateway configured by the deployment so users of that gateway only enter their key.
- Chat dictation keeps recording when you switch windows.
- Micos make routine, reversible decisions and keep working through recoverable failures. They ask for input when a missing decision or access blocks safe progress.
- Preview chat colors, the logo and fonts directly in Appearance, with wider settings controls and corrected system and Geist font selection.
- Managed text models wait for their own context limits if the catalog is still loading. Follow-up tool calls send the text and tool history accepted by the managed gateway.
- Keep the permission explanation in the Chrome side panel folded until you open Permission details.

## [0.48.0] - 2026-11-29

### Added

- Hosted apps can upload and display shared images when the operator enables object storage for assets.

### Fixed

- Hosted app assets can connect to an S3-compatible bucket with a scoped session credential.

## [0.47.0] - 2026-11-29

### Added

- Apps can turn on a room for the people who have them open: who is there (only the
  number, never names) and short messages that last an hour. People who can interact
  with the app can write; everyone who can open it can read. It is off unless the
  operator enables `MYCELLIOS_HOSTED_WEB_ROOM_ENABLED`.

### Fixed

- Micos now look for connected tools and native routines when asked to keep an external app up to date, and verify the first update and the schedule separately.
- When a connector cannot finish an authorized task, Micos check the result before continuing with available browser or desktop tools.

## [0.46.0] - 2026-11-29

### Added

- Apps can now save themselves: with the new "save a new version of the page" permission,
  people who can interact with an app keep the page as it is now, and save a regenerated
  version as a new one. If someone else saved first, the page is told to reload instead of
  overwriting it. People who can only read see the page read-only, and a save never changes
  which permissions the app has.

### Fixed

- Adding your own AntSeed connection no longer presets the Mycellios gateway. The form asks
  for your gateway URL and key, so the key goes to the gateway it belongs to instead of being
  rejected by Mycellios with "Invalid API key"; onboarding's AntSeed path works the same way.
- Free managed models form their own `Free` group in the Mico model picker instead of
  appearing under an `AntSeed` heading, so using the operator's free route no longer reads
  as a provider you configured.

## [0.45.0] - 2026-11-29

### Security

- On Windows, where the command sandbox cannot block the network, a command that must run
  without network access no longer runs at all, instead of running with network access.

### Added

- Share text, links, photos and files from your phone to a Mico. In the installed web app
  and the Android app, choose Mycellios in the share sheet, pick a Mico, and the content
  opens as a draft with its files attached. Nothing is sent until you choose Send.
- Micos can learn skills by themselves. When you correct a Mico, or a method clearly works,
  the background memory review can suggest one reusable skill in the Mico's main chat, with
  Save, Edit and Dismiss. Choose Automatic, Ask first (the default) or Off under Settings,
  Micos, Local memory. Automatic saves new skills by itself, leaves a short note that opens
  the skill, and still asks before changing a skill you already have. It uses the same
  review request and daily Credit limit, so it never adds a model call, and it never runs in
  groups, messaging channels, shared conversations, routines or Micos with isolated memory.
- Show the model, the price in Credits and the prompt before a Mico creates an image or video with
  your Credits. You can choose another model or duration, and the price is checked again before you
  approve. If you do not have enough Credits, the Mico waits on the card and you can add Credits from
  it. Nothing is charged until you approve, and never above the price you approved.
- Export a whole Space from its settings: the owner downloads one file with the Space's Micos,
  skills, routines, workflows, memory notes and conversation text, plus attachments up to a size
  limit. Keys, sign-ins, connections and secrets are never included, and the file says what a
  size or time limit left out.
- Bring a Mico from a Space export into another server: choose the export file under Import an
  agent → Another assistant, then pick the Mico.
- Connect your own Discord bot to a Mico in Settings → Messaging. Enter the bot token and
  application ID once; the token is saved encrypted and never shown again. After you link
  your direct messages, send `/ask` to the bot and your Mico answers there, with the same
  rules and limits as your other chat apps.
- Hifa Store apps can use `mycellios.use("storage")`, `mycellios.use("files")` and
  `mycellios.use("downloads")` through a small script the app host serves at
  `_mycellios/runtime.js`. Each call returns the capability, or `null` when the app
  cannot use it. Existing apps keep working unchanged.
- The first time an app uses saved data or files, Mycellios asks you whether to allow
  it. This device remembers an "Allow"; "Not now" lasts until the app reloads.
- Open a published app on its own, without the Store around it, at `/app/run/<app id>`.
- In Mycellios Desktop, open a published Hifa Store app in its own window with "Open as app".
  The window shows only the app, keeps its size and position, and opens again in the same
  window instead of a second one.
- Install an app on this computer from the Store. Installed apps are listed in the Store with
  Open and Remove. On Windows they also get a Start menu shortcut, and on Linux an entry in
  your apps menu, which open the app after you sign in. macOS lists installed apps in the
  Store only.
- Micos that build a Hifa Store app now follow a built-in "Build hosted web" skill: working
  screens, forms and empty or error states, the Agent look without decorative effects, saved
  data through `mycellios.use("storage")` that still works when saving is off, and the
  hosting limits. It includes a small starter app, and you can open it with
  `/Build hosted web`.
- Share an app privately. In the app editor, Share lets you choose who can open it: only
  you, everyone in its Space, chosen people in the Space (each one can view, use, or edit
  and publish) or anyone with the link. People you remove lose access at their next
  action. People who can edit change the app's files and publish it; its address and
  permissions stay with you.
- Apps can ask who is using them with the new `user` permission: whether the viewer is the
  owner, their role, an id that stays the same in that app, and the names of the people
  who have access. Public visitors stay anonymous.
- The credits card has a new look, a clearer "Connecting…" state and an animation when you
  start earning. A slim Low/Medium/High power bar sets how much of your PC is shared, and a small
  line shows whether the work runs on your graphics card or on the processor.
- Your own Discord bot now answers plain direct messages and @-mentions in server channels
  you approve, not only `/ask`. Use `/link`, `/new` and `/stop` in its direct messages.
- Connect your own Discord bot from the mobile app's Messaging settings too.
- The channel approval prompt names the Discord channel instead of "a group chat".
- A Mico that runs on your PC can install Gemini CLI or Kimi Code from the model menu when the
  ACP Registry lists a download your PC can check: Mycellios verifies its published hash before
  it unpacks or runs anything, also for the `.zip` downloads most Windows builds use. Entries
  without one, such as Cursor, say that you install them yourself.
- A CLI installed this way gets the same update notice as Codex and Claude Code when the ACP
  Registry lists a newer version; new turns wait while it is checked, and running ones finish
  on the version they started with.
- Sign in to Gemini CLI, Cursor or Kimi Code from the model menu in Mycellios Desktop: the CLI
  opens its own sign-in on your PC, in your browser or in a terminal window.
- When Gemini CLI, Cursor or Kimi Code lists its models, the model menu shows them and the
  Mico uses the one you choose; a CLI that lists none keeps its own model.
- On iPhone builds with Live Activities, the Lock Screen and Dynamic Island keep following a
  Mico's turn while the app is closed, and end with it. On iOS 17.2 or later, a turn that starts
  elsewhere (a routine or the web) can start one too. The real status line and the Mico's name
  appear only when notification previews are on; otherwise the text stays generic.
- When a Mico asks an ordinary question with fixed answers and previews are on, you can answer it
  from the Lock Screen, the Dynamic Island or your Apple Watch without opening the app. Approvals,
  secrets and typed answers still open the chat.
- The credits card has an "Automatic updates" switch for computers whose contributor runtime
  can update itself. When you turn it on, your computers install signed, verified updates
  while they are idle, instead of needing the one-time "Update this computer" step.
- On a Mac with Apple Silicon, a computer that kept its contributor identity but lost the
  program or its background service is repaired in place with the same identity, as on
  Windows.
- Self-hosted workers can summarize long conversations once they have been idle for a few
  minutes, so the next message starts faster: set `MYCELLIOS_PROACTIVE_COMPACTION=1` (off by
  default).
- Move your Micos to another Mycellios server from Settings → Transfer. The file is encrypted
  with a passphrase you choose, holds conversations, memory notes, skills and a list of files,
  and includes a credential only when you tick it. Importing the same file twice does not
  duplicate anything.
- A light self-hosted server for one person: one process with its own database runs the API, the
  jobs and the web app (`docker-compose.light.yml` or `npm run dev:light`).
- Private Micos appear in the sidebar below your other Micos, marked with a lock. Clicking one
  opens its private chat.
- You can attach files in a private chat. Desktop copies them into the Mico's folder on this
  PC, where its tools can read them. Nothing is uploaded.
- Private Micos can use local MCP servers that run as commands on this PC. Desktop asks you
  to confirm each command, and you turn each server on per Mico. Keys in its settings stay
  in the encrypted store on this PC.
- A Private Mico can answer with a Mycellios Credits model once you allow it in Desktop's own
  dialog. Only its model calls go through the cloud and are paid with your Credits. Its
  conversation, notes and tools stay on this PC, and nothing is stored in the cloud beyond
  usage. With an older server, the chat says Credits are not available yet.
- In a preview build with the command sandbox, Settings → Computer has switches to restrict the
  commands that Micos run on your PC and, on macOS and Linux, to block their network access.
- In the same preview, a Mico you talk to on your PC can ask to use a password from 1Password or
  Bitwarden in its commands once you turn this on. Each use asks you in Mycellios Desktop, and
  the Mico never sees the password.
- When Bitwarden is locked, Mycellios Desktop asks for your master password in its own window
  and keeps Bitwarden unlocked for 30 minutes at most. When 1Password is locked or not connected
  to its command-line tool, Settings explains how to fix it and opens 1Password for you.
- Apps can keep data that everyone who can open them shares, with the new shared data
  permission. Changes made by one person show up for the others within a few seconds.
  Each person also gets a private area that only they can see. The app's author decides
  which roles can read and change each kind of data, and can let only the person who wrote
  something change it. Public visitors can only read what the app makes public.
- The app editor shows how much shared data an app keeps, by collection, without showing
  its contents.
- The Mico assigned to an app can read and change its shared data when you ask, under the
  same rules, without editing the app's code.
- Apps can use your connected services with the new `connectors` permission. The app owner
  lists exactly which tools the app may call; when you use the app, it runs them with your
  own connection, never the owner's, and asks you first for each service, showing which
  tools may change your data.
- Apps can ask the Mycellios model with the new `model` permission. Each question is paid
  from your own Credits, up to 1 Credit per app each day, and the app asks you before the
  first one. Visitors of public apps never get either permission.

### Changed

- Publishing a new app no longer makes it public. New apps stay private until you choose
  "Anyone with the link" in Share. Apps that were already published stay public, and apps
  that were not stay private.
- Setting up "Earn credits" in Desktop now shows each step (downloading, verifying,
  installing, linking the computer, testing the GPU) instead of a single spinner, with a
  percentage only while a download is running.
- Setup and repair ask for administrator rights only once. A computer with an older
  contributor runtime gets the automatic-update version in that same step, without a
  separate "Update this computer" prompt afterwards.
- The power bar shows the level you picked while the change reaches your computer, and
  says so if the computer did not apply it, instead of jumping back to the old level.
- New contributor computers start at the Medium power level.
- Micos start answering sooner in a conversation you keep using: the server keeps its recent
  history ready and reads only new or changed messages, finds the model's key while it recalls
  memory, and no longer waits more than a moment for automatic memory recall (the Mico can still
  search its memory).
- A Mico that runs on your PC gets the PC ready as soon as its turn starts, before the request
  itself arrives.
- When several agent engine turns run on a PC that is low on free memory, the next one waits
  with "Waiting for this PC: it is low on free memory" instead of slowing the PC down, and starts
  as soon as another turn finishes or memory frees up. Set `MYCELLIOS_NATIVE_MIN_FREE_MB` to
  change the floor (1 GB on Windows and Linux; off on macOS) or `0` to turn it off.
- Self-hosted workers can raise the free memory a new turn needs before it starts with
  `MYCELLIOS_RUN_ADMISSION_MIN_FREE_MB`, and give each account a fair share of busy workers with
  `MYCELLIOS_ACCOUNT_RUN_SHARE` (default 8 live turns, `0` turns it off).
- Contribution setup on Windows now gives up after 45 minutes instead of 90. Runtime upgrades
  built from this release rewrite only the files that changed instead of reinstalling all of them.
- When the command sandbox is on, a Private Mico's commands run inside it and can write only
  in that Mico's folder.
- Revoking this PC's computer access no longer hides your Private Micos. They stay on this PC
  for the same account; signing out still deletes them.
- Micos start answering a little sooner: their saved notes are kept ready between messages and
  read again only when a note changes, and the last steps before a reply no longer wait for one
  another.

### Fixed

- In guest mode, longer answers stay in the conversation after a reload instead of clearing it.
- Earning credits from Desktop on Windows works again: the bundled runtime now includes the
  Windows service host it needs, so setup no longer stops before the service starts.
- A Windows PC that kept its contributor identity but lost the program or its service is
  repaired in place with the same identity, instead of being stuck on "Verify this computer".
- Desktop no longer asks "Use this computer?" before granting local access; signing in on the
  PC grants it, and risky actions still ask in the chat.
- Connecting your own Discord bot accepted no real application ID; it now does.
- A used-up free allowance, missing Credits or a request already running on the account now says
  what happened and what to do next, instead of "Something went wrong" or a raw provider answer.
- Adding an MCP server for some Micos no longer removes another server that was given to one of them
  meanwhile, in another tab or by an approval. If a Mico can't get access, the new server is still
  saved once and the form says so, instead of offering to add it a second time.

### Self-host upgrade notes

- Apply the `20261128120000_hosted_web_sharing` migration before the new release. It adds
  the sharing columns and table and keeps every existing app's visibility. Rolling back to
  the previous release keeps shared apps unpublished there; only public apps stay public.
- Apply the `20261129100000_hosted_web_docs` migration before the new release. It only adds
  a table, so the previous release keeps working on the migrated database.
- Both permissions are off until the server sets `MYCELLIOS_HOSTED_WEB_CONNECTORS_ENABLED=true`
  or `MYCELLIOS_HOSTED_WEB_MODEL_ENABLED=true` on the API. The model also needs Credits
  enabled. Apply the additive `20261129100000_hosted_web_model_allowance` migration before
  the new release; the previous release ignores the new column.

### Messaging upgrade notes

- Discord bot connections are off until the server sets `DISCORD_INSTALLS_ENABLED=true` on
  both the API and the worker, with an HTTPS `API_URL`. No database migration is needed.

## [0.44.0] - 2026-11-28

### Added

- Action sounds in Settings > Notifications now play for clicks, switches, menus, tabs, links
  and typing, in the chosen material. They also play once when a Mico asks a question or
  waits for your approval, when a turn you started fails, and when you add or skip files.
- A recording that reaches its time limit plays two short pips 10 seconds before it stops and
  a chime when it stops.

### Changed

- The Warm, Mechanical, Bubble and Press task completion sounds have richer, distinct tones.
  Choosing a sound in Settings plays it at once.

## [0.43.0] - 2026-11-28

### Changed

- In guest mode, the latest answer always ends with a "Get it running · Create free account" offer, and an answer
  that stopped at the length limit shows a notice with a Continue button. Guest answers describe what a Mico really does
  instead of recommending outside services.
- Make Micos on Anthropic models start replying sooner and cost less when their memory, notes
  or routine history changed since the last turn. Before, the whole instructions were sent
  uncached again; now only the part that changed is.

### Fixed

- Make replies start faster on servers whose Composio key is saved in Settings. Before, each reply
  asked Composio for its tools again and waited 2 to 3 seconds; now the list is reused for half an hour.
- End a Mico's turn right away with "Your PC did not answer in time" when its PC is asleep or
  closed. Before, a routine waited as if the PC were updating and tried again for about a quarter
  of an hour before failing.

## [0.42.0] - 2026-11-28

### Added

- The model picker now marks models with a small context window, so you can tell before choosing one that a Mico may not work well with it. A Mico needs about 32,000 tokens of context. The mark only informs; you can still choose the model.
- Guests now see the full Agent workspace instead of a separate chat page. Everything that
  needs an account stays visible but locked, and opens a short offer to create a free account.
- An empty guest chat suggests four things a Mico does on its own: work on a schedule, team up
  with other Micos, watch for a change and build something.
- The Mico rests under its last reply in a conversation.

### Fixed

- Guest chat now opens from the hosted Agent link. Opening Agent without an account went
  straight to sign-in, even on servers that turned guest chat on.
- Micos start answering a few seconds sooner: they reuse the tools they already know from connected apps and MCP servers, and check them for changes in the background.
- Micos on a Claude connection reply sooner after a pause: the shared start of the conversation now stays cached for an hour instead of five minutes.
- The first replies after an update no longer wait for every connected app and tool server to start up: Micos that were active recently get theirs ready in the background.
- A guest answer interrupted by a reload or a lost connection now continues by itself, and a
  failed answer always shows an error with Retry instead of leaving the message unanswered.
- Guest Mico keeps the whole conversation, not only the last few messages.

## [0.41.0] - 2026-11-27

### Added

- While a Mico thinks, its status line moves through short phrases instead of always saying
  "Thinking it through…". A real step (searching, reading files, running a command) still
  shows that step.
- A sidebar card offers the Mycellios Agent extension for Chrome, with a link to its Chrome
  Web Store page. Closing it keeps it closed on that device.
- Run a Mico on a model that works on your own PC, free and private. In Mycellios Desktop, open
  a Mico's model menu and choose **On your PC**: one button checks the PC, installs the fastest
  model that answers well there and switches the Mico to it. **Smarter, slower** offers a larger
  model when the PC can run it. Messages never leave the PC and use no Credits.
- Local models answer fast from the first message: opening the chat loads the model, and it
  remembers what it already read even after Mycellios Desktop frees its memory.
- See and delete the models installed on this PC, with the speed measured on it, in
  **Settings → Models → On your PC**.

### Changed

- The loading screen draws the whole app (rail, sidebar, chat header, messages and composer)
  on computers and the chat on phones, instead of a few floating bars.
- A Mico's computer settings show three clear choices: Your PC, In the cloud, and In the
  cloud, shared, each with one line on what it means.
- The "Answer" and "Review" labels in the sidebar use a quiet outline instead of a solid
  brown pill.
- When a This PC Mico's message is answered on the server because the PC is offline, the
  chat says so in the person's language, with a cloud mark and how to get the PC back.
- Anthropic API-key connections can keep the prompt cache for 1 hour instead of 5 minutes
  (Settings → Models → the connection → Advanced → Prompt cache). Replies after a pause up to an
  hour start faster; writing the longer cache costs more, so 5 minutes stays the default.

### Fixed

- A Mico's turn no longer fails when saving one of its steps has to wait a few seconds for the
  conversation (for example while another turn or a reminder is being saved in it).
- Reply sooner when a personal memory connection is slow or down. Before, every reply waited
  up to 2.5 seconds for its automatic memory search; now a memory that just failed is skipped
  for five minutes, while searches the Mico asks for still try it.
- Micos no longer fail with "This model's context window is too small" when two connections enable the same model: a Mycellios connection whose live catalog stopped serving a model no longer takes precedence over the connection that actually runs it.
- A slow Mycellios catalog read keeps the last known model window instead of shrinking every Mycellios model to the connection default, which made turns on Mycellios Free fail.
- The model picker hides Mycellios network models whose window is too small for a Mico, such as the decision model, and shows Mycellios Free first among the free models.
- An expired or already used sign-in link now starts a fresh sign-in by itself; a connection problem says so instead of claiming the link expired.

## [0.40.1] - 2026-11-27

### Fixed

- Center the messages on the sign-in loading screen. "This is taking a while." no longer
  sits to the left under the logo.
- Windows updates no longer fail on PCs where Windows PowerShell inherits the module list of PowerShell 7.

## [0.40.0] - 2026-11-27

### Added

- The model picker lists OpenCode's models: every model of the providers you signed in to in
  OpenCode on that computer (for example Gemini with a Google API key), and choosing one
  changes only that Mico's model, without editing your OpenCode configuration. The model set in
  OpenCode stays the default.

### Changed

- While a Mico is thinking, its row shows only the text, without the three dots over its avatar, and in Spanish it now reads "Pensando…".

### Fixed

- A Mico on This PC starts answering sooner: each turn no longer waits in line for the PC's details, and the PC no longer checks Codex, Claude Code and OpenCode before every turn.
- Micos start answering sooner: each turn reads what it needs at the same time instead of one thing after another, and connected tool servers are not asked for their tool list on every turn.

## [0.39.0] - 2026-11-27

### Added

- Help → Copy diagnostic report copies a short report with the app and server versions, how fast the
  server answers right now, the platform and the language, so you can paste it into a message to
  support. It holds no account, Mico or conversation data and is never sent anywhere by itself.
- In the Chrome extension, Micos can now click, type and scroll in your pages when you turn on "Let
  Micos click and type" in the side panel. It is off by default and separate from sharing tabs. A tab
  a Mico uses joins a colored tab group with its name, glows with that color and shows a cursor, and
  the Mico stops when you use the tab. The extension always asks you before a Mico types into a
  password or code field, enters payment details, signs in or keeps a download, whatever approval
  mode you use, and a download that starts while a Mico acts is held until you decide.
  Mycellios, the Chrome Web Store and password managers are never opened or touched.
- In the Chrome extension, Appearance has a Dictation microphone button that opens a tab where you
  allow the microphone once, because Chrome cannot ask for it inside the side panel.
- A Memory page in the side rail shows every note your Micos keep in this space, grouped by
  General and by Mico. Open a note to read it, edit it or create a new one, and link notes by
  writing `[[note name]]`. Each note lists the notes that link to it and shows its own
  connections beside it.
- The Memory page has a graph view of how your notes connect, with each Mico in its own colour.
  Notes with many links draw larger; links to notes that do not exist yet appear as hollow
  dots you can click to create them.
- "Memory in context" in a Mico reply's More menu lists the memory notes that reply had
  available, and opens any of them on the Memory page.
- Show under each Mico reply how many memory notes it had in context. Select it to see the notes.
- Show on each memory note the conversations where it was learned, and open them from there.
- Show the notes Micos keep for each task conversation on the Memory page, under the conversation's title.
- Export your memory as Markdown files in a ZIP, and import Markdown files or such a ZIP. Import never replaces a note that already exists.
- In the Chrome extension, clicks and typing by a Mico now work like yours on sites that ignore
  automated events: turning on "Let Micos click and type" also asks Chrome for its debugger, and
  Chrome shows a bar while a Mico works in a tab.
- A Mico can look at one of your shared tabs as a picture, without its own overlay, when it needs
  to see the layout, a chart or an image. It asks before a new site, like reading does.
- Servers can let visitors try Mico in an ordinary browser tab without creating an account. When
  the server turns on guest chat, the signed-out Agent page opens a text-only chat on the free model
  with a small message limit, a visible privacy notice and Create account / Sign in buttons. The
  conversation stays only in that tab. Desktop, the Android app and installed web apps still ask
  you to sign in, and guest chat stays off until the server enables it.
- Realtime calls: when the server offers them, turn on Settings → Voice → Realtime calls to
  talk with a Mico that answers as you speak and that you can interrupt. They use your own
  OpenAI voice key, which OpenAI charges. The Mico still does the work with its own tools and
  approvals. If the realtime voice cannot start, the call continues with the standard voice.
- During a call, the Mico tells you when work in another conversation finishes, fails or
  needs your answer.

### Changed

- The model picker lists Claude Code and Codex models straight away: your PC reads them when the app starts, answers with the last list while it checks again, and the list is requested as soon as you point at the model button.
- "Loading models…" now appears only under the provider whose models are actually loading.
- "Needs you" at the top of the sidebar now shows the question each Mico asked and how long it
  has waited, instead of only "Waiting for your answer".
- A Mico's question no longer expires. You still get one reminder after 4 hours, and you can
  answer days later: the Mico continues from where it asked. Approvals, password requests and
  screen takeovers still stop after 24 hours.
- Replies from account models reach a Mico running on your PC sooner: the server sends each part of the answer as soon as it is ready instead of waiting for the PC to ask for it.
- A Mico's Computer settings are simpler: one "Works on" choice (This PC, Server just this Mico,
  or Server shared) with a short note saying what it can reach, and a "Notes it reads" choice
  for memory. Both save as soon as you change them, without a Save button. "Use this PC" now
  explains that it moves the Mico from another of your PCs.
- A conversation a Mico opened for itself no longer takes one of its 8 slots while it only waits
  for your answer to a question, so the Mico can keep starting new work. A Mico can keep at most
  32 such conversations open in all.
- Sidebar search results are grouped by kind (Micos, Groups, Messages, Files, Links, Routines)
  with a count, one line each: the Mico's face or an icon, the name and what it is about, with
  your search marked. Results no longer repeat the name or show "CONVERSATION" and "FILE"
  labels, and files say whose they are instead of their type and size.
- A Mico running on your PC hears from the server sooner: messages for its work arrive on one connection that stays open, instead of a new request for each message.
- Messages between the server and a Mico working on your PC no longer repeat the account check for every message of a run that was already checked when it started, so they pass through faster.
- Micos link related memory notes as [[note name]] and keep distinct topics in their own notes, so the memory graph shows how notes connect.
- Memory exports open as an Obsidian vault: each note starts with properties for its owner, whether it is always included, its date and its conversation. Importing the export again removes them.

### Fixed

- Your answer to a Mico's question now shows as your own message, on your side of the chat, with
  the question under "View question". Before, it looked like something the Mico had said.
- When you ask a Mico on a Mycellios server computer to work on your own PC or browser, it now
  says it cannot reach them and points to Mycellios Desktop or Chrome tab sharing, instead of
  asking for your address and sign-in.
- Micos that work on your PC wait less between steps: a finished model reply no longer sends an
  extra cancel to the server, and checkpoint and tool-completion notices no longer wait for a reply.
  This removes about one server round trip per model call and two per tool call.
- A chat whose latest messages are mostly folded routine runs now loads its earlier messages by
  itself until the window is full, instead of waiting for "Load earlier messages" page after page.
- Changing a Mico's computer no longer fails with "Internal server error" when its folder was made
  on another PC. The connected PC has nothing to save, so the switch keeps the last saved copy and
  goes ahead.
- Moving a Mico off This PC while Mycellios Desktop cannot hand over its files now says to check that Desktop is open and connected, instead of showing "Internal server error".
- The model picker keeps your last Mycellios model list while Mycellios restarts for an update,
  and tries again by itself before showing an error. Before, it showed "Could not load the
  catalog" for a few minutes after each update.
- When Mycellios is not answering, choosing a model explains it in your language instead of an
  English message about credits.
- When a Mycellios update restarts the server while a Mico is working on your PC, the chat now says so
  instead of asking you to check your PC. You still review what the Mico already did before continuing.
- The Windows installer no longer fails a first installation on PCs where PowerShell scripts are
  restricted (common on work laptops). With nothing installed yet, it installs without the update
  safety copy, which only matters when replacing an existing version.
- Running the Windows installer while Mycellios is still open now asks you to close it first, instead
  of saying the update could not be prepared. Nothing was changed in either case.
- The Windows installer can now update Mycellios on PCs whose security policy restricts
  PowerShell scripts (common on work laptops), keeping the safety copy that restores the previous
  version if an update fails. On those PCs, update by downloading the installer: the in-app
  Restart cannot run there and offers the download link instead.
- Stopping tab sharing, or turning off clicking and typing, now answers any question the panel was
  still asking with "no" instead of leaving it open.
- Approving a request by voice during a call works again, in Spanish and English: a clear
  yes allows it once and a clear no denies it. Anything else is not taken as an answer, and
  "always allow" stays on screen.
- Calls no longer send room noise to transcription or freeze after an empty transcript.
- Transcription with an OpenAI voice key spells your Micos' names correctly, and a
  transcript that only repeats those names is ignored.

## [0.38.0] - 2026-11-27

### Added

- Mycellios now asks, once in a while, whether you are enjoying it and invites you to star the project
  on GitHub. It only appears after a few visits over several days, "Not now" hides it for a month, and
  it never comes back after a second "Not now" or once you open GitHub.
- Each chat now shows how full its context is, as a small ring beside the model picker, read from the
  latest answer's real usage. It turns amber past 70 % and red past 90 %, and its tooltip explains that
  older messages are summarized automatically when it fills up. It stays hidden for models whose
  context size is unknown.

### Changed

- The conversation header is simpler: the Mico's name is the main chat tab, followed by your
  conversations, New conversation and a chevron for all conversations. Tasks stays in the rail
  and chat search opens with Ctrl/Cmd+F.
- Menus and popovers stand out from the page with a raised surface, a fine edge and a soft shadow.
- "Generate AI" is now "Earn credits", with a sprout that sways while your computer contributes and
  a new press animation; Credits show two decimals large, the rest small, and a gift icon for promotions.
- A working Mico shows three rising dots over its avatar and a light that moves across its line.
- Settings navigation is more compact on desktop.

### Fixed

- Replies start sooner: the server no longer freezes for seconds while it saves an encrypted
  secret, which every push notification and connector token renewal did.
- Your message and a "Thinking it through…" line appear the moment you press Send, including
  in a new conversation, instead of after the server answers.
- A turn that has started reads as working instead of "Status not confirmed".
- Claude Code and Codex keep their conversation when a routine updates your notes or memory,
  instead of starting over and resending the whole history.
- The Usage page loads in about a second instead of tens of seconds.
- The usage panel opens on hover at once, shows OpenCode Go limits (5 hours, week and month)
  and no longer lists the same ChatGPT account twice.
- "Working in another conversation" only shows while your message is still waiting.
- Computers that started contributing before automatic runtime updates can now get them. When
  Desktop finds such an installation, the sidebar shows "Update this computer". It is a one-time update
  that keeps the computer's identity and settings. Afterwards the runtime updates itself.

## [0.37.0] - 2026-11-27

### Added

- Desktop shows Codex, Claude Code and OpenCode updates as a notice at the top right: the new version with an Update button, live download progress, a Retry button if it fails, and a short "updated" note when it finishes.

### Fixed

- Switching between Micos no longer reloads the model catalog, account and quota reads each time, so the new chat loads with less waiting.
- Opening a project chat reuses your Space's skills, chat apps, memory and voice settings instead of
  reading them again from the server each time.

## [0.36.0] - 2026-11-27

### Security

- The desktop-protection guard now refuses `killall5`, which ends the whole graphical session
  the same way `killall` does.

### Added

- Your Micos can read a page in your shared Chrome tabs. The side panel asks before each new site:
  allow once, always allow or deny. Pages are read only when the Mico uses your own model provider
  or a Mycellios-managed one with a contract, never the free route or the contributor network.
  Mycellios, the Chrome Web Store and password managers are never read, and password and card
  values are hidden.

### Changed

- Codex, Claude Code and OpenCode Micos now work on several conversations at once, up to the
  Mico's conversation limit, and the main chat never waits behind side conversations. Before,
  each of these Micos answered one conversation at a time. Self-hosters can set
  `MYCELLIOS_NATIVE_CONCURRENCY=0` on the API and worker to keep the old behavior.
- Claude Code and Codex stay ready for 5 minutes after a reply instead of 30 seconds, so the
  next message in the same conversation starts faster.
- Fold the "Needs you" and "Projects" sidebar sections from their titles. Folded "Needs you"
  keeps a count of what waits, and each device remembers the choice.
- Simplify the conversations menu: one line per conversation, aligned status marks, and routine
  runs under their own "Routines" heading instead of a badge on each row.
- List free AntSeed models under their own "AntSeed · Free" heading in the model picker, and
  set the agent programs installed on this PC (Claude Code, Codex, OpenCode) apart from the API
  connections that share their logos.
- Show the Mycellios model list at once from the last catalog this device read, while the live
  one loads, and keep the catalog on the server for a minute so the picker opens quickly.
- Move "Open floating chat" to Chat tools. A narrow chat header now hides secondary actions
  instead of letting them overlap the conversation tabs.
- Show created, archived and deleted Mico notes as small status lines, like routine runs.
- Show only a quiet arrow for the steps of a turn that is still running.

### Fixed

- Mycellios asks the server for less in the background, so chats open and refresh faster when
  several windows or devices are signed in. The task menu checks idle work less often, the Mico list
  and project folders refresh at a calmer pace, and switching between chats reuses your Space
  settings instead of reading them again.
- Offer browser contribution instead of a permanent "Could not confirm contribution" error when
  Mycellios Desktop shows a server other than the official Mycellios app, such as a self-hosted
  server. Desktop only runs this computer's contribution for the official app, so retrying never
  helped.
- A Mico that controls a desktop computer can now run ordinary shell commands that read `$?`,
  `$#`, `$$` or `$!`. Before, the desktop-protection guard refused them as unresolved variables
  even though they only ever hold digits.
- Opening a project chat in Mycellios Desktop no longer reads again the history of every Mico that is
  waiting for your answer, and the Mico list formats its times without rebuilding the formatter for
  every row.
- Stop dictation as soon as it starts when the microphone sends no sound or transcription is
  unavailable, with the reason, instead of failing after you have spoken.
- Make the Settings close button respond to every click on macOS, and keep the window buttons
  clear of the Settings title and of the first controls in narrow windows.
- Keep the sidebar resize handle on the sidebar's edge on macOS.

## [0.35.0] - 2026-11-26

### Security

- Changing a remote MCP server's address no longer keeps its saved bearer token. Enter the token again for the new address.

### Added

- Share your Chrome tabs with your Micos from the Mycellios side panel. Turn on **Share tabs** and a
  Mico in a chat you start from that browser can see the titles and addresses of your open tabs. It
  cannot read or use the pages. Sharing is off by default and stops with **Stop sharing**, when you
  close the panel or when you remove the permission in Chrome.

### Fixed

- Make the Desktop reconnection screen easier to follow. Connecting with a shared link is now
  the only form shown, preparing this computer is a secondary link, and the duplicate Quit
  button is gone.
- Show the Claude and ChatGPT subscription quota after the sign-in token expires. Before, the
  Usage panel asked to reconnect the account a few hours after each use, even though it was
  still connected; it now renews the token first.
- Opening a Mico from the sidebar is faster: the first Micos in the list load their history in the
  background, and hovering or pressing any other Mico starts loading it before the chat opens.
- Centre the macOS window buttons in the left navigation bar. Before, the third button touched
  the bar's border line.

## [0.34.0] - 2026-11-26

### Changed

- A Mico on Claude Code answers the next message of the same conversation sooner: for 30
  seconds after a reply, Claude Code stays started instead of launching again for each
  message, as Codex already does.

### Fixed

- Load short conversations in one history response when opening them in Mycellios.
- A message that waits while its Mico is busy in another conversation now starts as soon as
  that conversation finishes. Before, it could wait up to 30 more seconds.
- A waiting message names the conversation it waits for, such as "Waiting for “Daily scout”
  to finish", instead of only "Queued".
- Opening a conversation shows its messages and starts receiving the reply sooner: status
  reads for the header, rail and composer menus now wait until the messages load.
- A Mico on Claude Code, Codex or OpenCode no longer makes your messages wait while one of
  its routines with a separate browser runs. Those routines run on a server computer with
  the Mico's server model, so they now run beside your conversation instead of taking its
  turn.
- On Windows, Restart to update no longer fails with "Could not restart. Try again." when
  Windows briefly refuses to start the update helper. The app now tries again by itself for
  about 30 seconds before it shows the error.
- A Mico working on your computer can resume from a saved tool checkpoint when
  the server connection drops. Commands with an uncertain result are checked
  before the Mico can make more changes.
- On Windows, the installers of earlier updates are deleted again after an update. Before, a
  backup left by an older update stopped the cleanup, and each new version added about 590 MB
  that stayed on disk.

## [0.33.0] - 2026-11-26

### Added

- Start workflows from text summary and draft review templates.
- Test a step or run from it using saved inputs and a new execution.

### Fixed

- Start preparing recent project messages as soon as Desktop opens so older chats do not have to wait for the sidebar.

## [0.32.0] - 2026-11-26

### Added

- A routine with a separate browser uses an isolated server computer while your Mico keeps its usual computer.

### Fixed

- Open more project chats faster by preparing their latest messages across folders before you click.

## [0.31.3] - 2026-11-26

### Fixed

- Routines with a separate browser can see their navigation tools from the start of the run.

## [0.31.2] - 2026-11-26

### Fixed

- Start loading the last opened project conversation earlier when launching Mycellios.

## [0.31.1] - 2026-11-26

### Fixed

- Mycellios prioritizes the last project chat you opened when preparing conversation histories at startup.

## [0.31.0] - 2026-11-26

### Changed

- Codex conversations show when the model starts thinking, even before the first reply text arrives.
- Follow-up messages can reuse the Codex process and loaded conversation, so the model can start sooner.

### Fixed

- Agents can start processing a saved message while the live chat notification is still being delivered.

## [0.30.0] - 2026-11-26

### Security

- A configured MCP action can require one-time approval for an exact account, space, Mico, and connector. The approval card stays in the chat and other tools keep their existing approval settings.

### Added

- Prepare a paused morning briefing from Routines.
- Import and export workflow drafts and match their Micos by name.
- Pause workflows for owner approval. Independent branches can run together, and joins wait for their results.
- Browse and restore workflow versions. Restoring a version pauses its schedule.
- Connect a saved workflow version to a signed webhook and revoke the signing secret from the editor.
- Use Mycellios CLI from the Windows, macOS and Linux Desktop resources.
- Declare typed answer fields and use their verified values in workflow conditions and later steps.
- Repeat a workflow section from a condition, with a fixed limit on passes.
- Let routines opt in to a fresh browser on a managed isolated computer.

### Fixed

- Desktop asks before quitting while a Mico is still working on this computer.
- Project conversations start loading sooner when you point to or tab to a folder, so opening a chat right away is more responsive.

## [0.29.0] - 2026-11-25

### Added

- Behind the server setting `MYCELLIOS_SPACE_MEMBERS_ENABLED` (off by default), the server side
  of sharing Micos in a space other than Personal: the owner or an admin shares a Mico with
  chosen people or with everyone in the space, and each person talks to it in their own
  conversations. The Mico's owner pays in Credits, up to a daily limit per person (1 Credit per
  day unless the owner sets another; 0 pauses their messages), and can read those
  conversations. The invitation page now says so. A person's turns never use the owner's
  memory, connected apps, secrets, computer, schedules or other Micos. The screens to share a
  Mico and to talk to one come in a later release; with the setting off, nothing changes.
- Scripts can use a token scoped to one Mico. Its owner can disable access or
  revoke a token without changing the Mico's other credentials.
- Allow selected programs launched by a Mico on This PC to use its AI through OpenAI or Anthropic text requests. The billing owner can set a Credit limit per turn in Mico settings.

### Fixed

- Project chats prepare their recent messages in the background so opening them can show the history immediately.

### Self-host upgrade notes

- Apply the additive migration `20261125120000_space_member_sharing` before starting this
  version, and run the API and worker of this version together before turning
  `MYCELLIOS_SPACE_MEMBERS_ENABLED` on. It adds the `mico_shares` and `mico_share_members` tables
  with row-level security and nullable columns that name the person behind a conversation,
  message, turn, upload, receipt and Credit hold. People's turns run only on Mycellios Credits,
  so a Mico on the owner's own key or sign-in answers them with a refusal.

## [0.28.0] - 2026-11-25

### Added

- Update managed copies of Codex, Claude Code and OpenCode from the model picker. Mycellios
  shows the new version and verifies its package before installing it. Ongoing turns keep
  their version and new turns wait while the update is checked.

### Fixed

- A configured text model can take over when a reasoning model is rate-limited on a text request that has no explicit thinking preference.
- Waiting for replies can fold away on desktop. On small screens, a compact button opens replies and queued messages in one sheet.

## [0.27.0] - 2026-11-25

### Changed

- The conversation bar has a dedicated Main chat tab and a labeled list of all conversations. The list marks which conversations are open as tabs.

### Fixed

- Opening a project conversation keeps the workspace and Projects sidebar visible while its chat history loads.

## [0.26.0] - 2026-11-25

### Added

- Ask a Mico in your own chat to create a signed webhook routine. The chat card
  provides the event URL and lets you reveal the signing secret once.

## [0.25.0] - 2026-11-25

### Added

- Choose the Claude Code model and effort in the chat model menu, from the models your signed-in
  Claude Code account offers. Micos on This PC also list the Codex models of that PC.
- A "Use my Claude Code settings" switch in the model menu of a Claude Code Mico on This PC loads
  your own Claude Code instructions, hooks and skills. It is off by default.
- Mycellios publishes its own self-host images, built from this repository for amd64 and arm64:
  `ghcr.io/mycellios/mycellios/app`, `computer` and `updater`, tagged `sha-<commit>` and `edge`
  from main, and `v<version>` for each Desktop release, which also tags its commit `v<version>`.
  The installer, the Compose files and the updater keep their current images until a later
  release moves them.
- Sign in to ChatGPT (Codex) or Claude Code on your PC from the chat model menu. In Desktop the
  program's own sign-in opens on that PC; from the web or a phone, Codex shows a one-time code
  to enter on its sign-in page. Claude Code signs in from Mycellios on that PC.
- Sign out of Codex or Claude Code on your PC from the same menu, after a confirmation. It also
  signs you out of that program in your own terminal and in every Mico on that PC.
- Routines and Workflows are now available. The side menu, the computer panel and links open
  them instead of showing Coming soon. Your saved routines and workflows stay as they were.
- The plan usage beside the workspace rail now shows the ChatGPT (Codex) plan of your PC while a
  Mico that works on This PC is open, the same way it shows the plans of your model accounts.
- Behind the server setting `MYCELLIOS_SPACE_MEMBERS_ENABLED` (off by default), the owner or
  an admin of a space other than Personal can invite people by email or with a one-use link,
  valid for seven days. People who join see the space in the space menu with its owner's name,
  can see who is in it and can leave; the owner changes roles and anyone who manages the space
  can remove a member. Sharing Micos and talking to them in a shared space come in a later
  release. With the setting off, nothing changes.
- The server answers `GET /api/v1/status` with only `{"status":"ok"}` or
  `{"status":"degraded"}`, from the same database check as `/ready` and with no version or
  other details, so a status page or uptime monitor can tell whether Agent works. `/health`
  is unchanged.
- Codex, Claude Code and OpenCode Micos can work in several conversations at once, up to the
  Mico's conversation limit, and their main chat no longer waits behind those conversations.
  This stays off until the server's operator turns it on; until then these Micos still work on
  one conversation at a time, main chat included.
- Mycellios Desktop runs at most 6 agent engine turns (Codex, Claude Code or OpenCode) at once on
  your PC. Another turn waits, says so in its conversation, and starts when one of them finishes.
- Install Codex, Claude Code or OpenCode on your PC from the chat model menu when it is missing.
  The menu shows the version, the npm package it comes from and the download size first. Mycellios
  checks the download against the hash its maker published before it runs, needs no administrator
  rights and leaves any copy you installed yourself as it is.
- Each webhook routine now has its own address and secret. Senders sign events in the Standard
  Webhooks format, and an event signed more than five minutes away, sent again with the same id
  or past 60 in an hour does not start another run.
- A webhook routine can wait for one event type and check fields of the event before it runs.
  Events it skips, and events that arrive while it is paused, show in its run history.
- Rotate a routine's secret without missing events: the previous one keeps working for 24
  hours. Revoke ends both at once, and Send test event runs the routine on a signed sample.
- The Chrome side panel has its own appearance settings. Choose Mycellios, white, dark or system colors and optionally tone down branding and Mico avatars with Discreet mode.
- A Mico using the browser on its server computer can now press keys such as Enter, Tab or
  Escape, scroll, point at a menu to open it and wait until a page shows what it expects. Opening
  a page also shows the Mico what is on it, and it reads long pages to the end. When a step makes
  the page ask a question in a pop-up, the Mico reads it and answers it before going on. A
  computer gets these after its owner updates the computer image; until then the Mico is told
  that the step needs a newer image.

### Changed

- The model picker marks Claude Code or Codex as "Sign in required" when that program is installed
  on the Mico's computer but nobody is signed in to it, instead of letting you choose it and fail
  on the first message. The Mico's current choice stays selectable.
- Claude Code now works in the Mico's own folder on your PC (or its linked project) instead of a
  hidden folder. The first message after updating starts a fresh Claude Code session that keeps
  the conversation history.
- A new Mico on This PC starts on Claude Code, or else Codex, when that program is already
  signed in on your PC and you did not choose a model when creating it. You can switch it to
  another model from the model menu.
- When your PC is offline, a Claude Code, Codex or OpenCode Mico on This PC answers new messages
  on the server with its saved model (or your main model) instead of waiting, and the chat says
  so. Without any model it keeps saying that the PC is offline.
- Your existing Micos on This PC move once to Claude Code, or else Codex, when that program is
  signed in on your PC. Only Micos that are not working move, each chat says so, and choosing a
  model in the model menu takes a Mico back for good.
- When your PC has its own copy of Codex, Claude Code or OpenCode and one that Mycellios installed,
  Micos use yours if it is the same version or newer.
- Adding a webhook to a routine no longer creates the Mico's shared webhook key. Senders that
  already use that key keep working for routines that have no secret of their own.
- Self-hosted Mycellios installs and updates from this repository: the installer, the Compose
  files and the updater sidecar use the `ghcr.io/mycellios/mycellios` images and this
  repository's `v<version>` releases, and the installer fetches its files from the tag it
  installs. `bash install-images.sh --release v<version>` installs a release instead of `edge`.
  Desktop's Docker stack uses the images of its own version from this repository too.

### Fixed

- When a Mico opens a conversation of its own for part of a task, it now tells you the result in
  its main chat even when an update or a lost PC connection stops the turn in which it reads that
  result. That turn starts again on its own, up to three times over about eight minutes, and the
  Mico checks what it already did before going on. Before, the result stayed in the other
  conversation and the main chat said nothing.
- Fixed chat history loading and jumps to individual runs in grouped routines.
- Kept emoji-only Mico replies visible in natural mode and made long routine summaries easier to read on phones.
- Reduced redundant rendering of settled messages while a reply arrives.
- Load routine suggestions when you type a mention instead of making one routine request per Mico as the chat opens.
- Rapidly switching chats now reuses the Space's recent task overview instead of making duplicate requests.
- A conversation whose run failed before saving a message now explains what happened alongside the existing recovery controls.
- Switching to a chat in another Space now continues if the browser stalls while capturing the transition.
- When one Mico asks another for something, an update or a lost PC connection no longer ends the
  exchange. If the turn of the Mico doing the work stops halfway, it starts again on its own, up
  to three times over about eight minutes, and the Mico that asked keeps waiting for the answer
  instead of being told it failed. The same happens to the turn in which the Mico that asked
  tells you the answer. Each Mico checks what it already did before going on. Before, the
  request failed at once or the answer never reached you.
- Open a chat with its recent messages first, with earlier history available when you scroll back.
- Prioritize messages over background controls when opening a chat for the first time.
- Create Routine on the Schedule page opens a new routine for the Mico you picked. Before, it
  opened the Mico's computer panel.
- Start new chat history at selection and keep deferred controls from refreshing all at once.
- On macOS and Linux, Mycellios opened from Finder or an app launcher now also finds the coding
  programs your terminal finds (for example ones installed with Homebrew or npm). Before, they
  showed as not installed.
- Reopen the official cloud workspace in Desktop when the bundled interface stalls during startup.

### Self-host upgrade notes

- Apply the additive migration `20261125100000_space_members` before starting this version. It
  adds the `space_invitations` table with row-level security and makes a new organization
  membership join the organization's default space only for an owner, so a person invited to
  one space never reaches the owner's Personal space. Set `MYCELLIOS_SPACE_MEMBERS_ENABLED=true`
  to turn the feature on and `MYCELLIOS_SPACE_MEMBER_LIMIT` (2 to 100, default 20) to change
  how many people a space can hold. Email invitations use the email provider already configured
  for sign-in; without one, share the link instead.
- Set `MYCELLIOS_NATIVE_CONCURRENCY=1` on the API and the worker to let Codex, Claude Code and
  OpenCode Micos run several conversations at once. Leave it unset to keep one turn at a time.
  A generic ACP agent always stays at one turn.
- An install whose `.env` still names the images of the project Mycellios Agent was imported from
  keeps them until you move it. Rerunning the installer asks once (`--move-images` and
  `--keep-images` answer without asking), and the updater sidecar offers the same with
  `POST /move`. The move first checks the database and changes nothing when it records a
  migration this repository does not ship. Until it moves, the updater refuses official updates
  instead of pulling this repository's releases onto the other images.

## [0.24.0] - 2026-11-24

### Added

- Word documents (.docx) open in the file preview, with headings, lists, tables, and bold,
  italic, underlined and struck text. You can attach them to a chat, and a Mico can send them
  back. Before, Word files could not be attached and opened only in another app. Shared links
  to a Word file still download it.
- Groups can share up to 8 folders from your PC. In Group settings → Folders, add folders with Mycellios Desktop; the group's Micos on This PC can change files and run commands in them during group turns, and the list shows which members can't reach them.
- A Mico can ask for your location when a request needs it, such as "restaurants near me".
  It shows a card in the chat and nothing is sent until you answer it. Share location sends
  your current position once, rounded to about 100 m, in the web app, the installed phone app
  and the Android app; anywhere, including Desktop, you can type a place instead or choose not
  to share. The Mico receives the location only while it works on that request, and it is
  deleted when the request ends. The card and your activity list never show it and the
  Mico's steps in the chat hide it, but the Mico's own reply, and a notification quoting
  that reply, can still mention the place.

### Fixed

- When you connect a Mico on one computer while it is still working on another, Mycellios Desktop
  now says so and asks you to wait or stop it there. Before, it asked you to sign in again or
  reconnect the project, which did not help.
- Generate AI can always be paused while your computer is contributing, even after the
  contribution status could not be read. Before, the button only offered Retry and could
  not stop the contribution.
- The card that opens when you rest on a Mico in the sidebar keeps long messages and
  conversation titles inside it instead of spilling over the chat.
- In the natural response style, the short notes a Mico writes while it works no longer show up cut
  in pieces, such as "Sigo" and "dond" on separate lines. A note appears once it is complete, and a
  note the Mico already showed in the same turn is not shown again.
- When a program a Mico runs on your computer needs its own AI, the Mico first checks whether
  Claude Code, Codex or OpenCode is already signed in there and only asks you when none is.
  Before, it asked which AI to use even when one was ready.
- Creating a Mico shows the model picker directly. Before, it sat inside a second
  "Model · automatic" section that never changed after you picked a model.
- Micos that work on your PC answer, write files and run commands much sooner. Before, a
  reply reached the PC a few words per round trip to the server, writing a long file could
  take minutes, and every step waited for extra confirmations from the server.
- During the closed beta, creating an account without an invitation now says that new accounts need
  an invitation and that you should open your invitation link in the same browser. Before, it only
  said that the account could not be created.
- A Mico that hands work to another Mico now comes back to you with the result even when an
  update or a lost PC connection stops the turn in which it reads that result. That turn starts
  again on its own, up to three times over about eight minutes, and the Mico checks what it
  already did before going on.
  Before, the conversation stopped there without an answer.
- When the other Mico could not do the work, the Mico that asked now knows why, for example
  that several PCs are connected and none was chosen for that Mico, and can tell you. Before, it
  only knew that the work had failed.

## [0.23.0] - 2026-11-24

### Added

- Talk to a group by voice. The voice conversation button now shows in a group's message box:
  what you say goes to the group like a typed message, and each Mico that answers is read
  aloud in its own voice as soon as it finishes. The panel shows the Mico that is speaking or
  working, else the group's lead.
- "Read new replies aloud" now works in groups too. It reads the first answer to your newest
  message, or the answer of the Mico you named, in that Mico's voice.

### Fixed

- Show the Credits balance more reliably when the Mycellios service is busy. The server now
  shares one short balance read per account, and still reads a fresh balance after a turn
  ends or contributed work is verified.
- Mycellios checks for computer updates much less often while none is running, and not at all
  while the window is hidden. Progress still appears at once when you start an update, and an
  update started on another device appears within a minute.
- A PC connected to a project folder now waits for work instead of asking the server every
  two seconds, which cuts its background traffic sharply. New work still starts right away.
- The web app can update when you click Update with a saved chat draft. Your draft is still there after the page reloads.
- Once every teammate has answered, "Waiting for replies" shrinks to one "Replies in" line
  that closes as soon as you click it. Before, the full list stayed open and closing it waited
  for the server.
- Mycellios Agent can open in Chrome's side panel with the Chrome Web Store version of the extension.
- Windows updates no longer fill the disk. Each update kept a full copy of the previous
  version (about 1.5–2 GB) next to the app and never removed it. Now only the two most recent
  copies stay, for rolling back by hand, and older ones are removed after the next successful
  update.

## [0.22.0] - 2026-11-24

### Added

- Open Mycellios Agent in Chrome's side panel with the new Mycellios browser extension. It uses
  your existing Mycellios sign-in. The extension is not in the Chrome Web Store yet; load it from
  `apps/browser-extension` as an unpacked extension.

### Changed

- The Mycellios browser extension uses icons at the exact sizes Chrome expects, so the toolbar and
  extension pages show a sharp icon.

## [0.21.3] - 2026-11-24

### Fixed

- When a Mico needs you on its computer, the top bar no longer overlaps: the
  "Needs you" label keeps its place and the bar shows one main action, "I'm done".
  Skip, Show desktop and Stop are in the "…" menu, and Teach a task waits until
  the request is answered.
- While the computer's screen is still starting, the view says it is connecting
  instead of showing an empty page.
- Mycellios uses much less server time while it sits open: the list of Micos refreshes every
  3 seconds only while one is working (every 15 seconds otherwise), and the Desktop dock no
  longer reloads a waiting Mico's whole chat on every refresh.

## [0.21.2] - 2026-11-24

### Fixed

- OpenCode in Desktop can use Mycellios tools to read and edit files in a linked project.

## [0.21.1] - 2026-11-24

### Fixed

- Pause and resume on "Generate AI" now reach the computer. Before, the network refused the
  command and the button kept showing Pause.
- Work a Mico does on your PC is saved again when its folder holds a file larger than 8 MB,
  such as a video it made. Before, one large file stopped the whole folder from being saved.
  Files over 100 MB stay on the PC only.

## [0.21.0] - 2026-11-23

### Added

- Run OpenCode in an authorized Desktop project folder or task worktree and reopen its session in that project.
- Choose from the coding engines available on the Mico's selected computer. When Desktop is offline, its coding task waits for that computer.
- Each routine can now run in its own conversation or in the Mico's main chat, with a "Run in
  its own conversation" switch in the routine settings. A routine in its own conversation no
  longer waits behind a question or a takeover pending in the main chat. Routines a Mico
  creates outside a group now get their own conversation too, unless it is asked to post in the
  main chat; routines in a group stay in the group.

### Fixed

- Sending a message in a conversation opened from its tab no longer fails with "Load this task
  conversation before sending changes". The conversation is now checked on the first send
  instead of refusing it.
- When the server does not answer while Mycellios Desktop checks access to this computer, the
  chat now says the message was not sent and to try again, instead of showing a technical
  "Error invoking remote method" message. A server outage no longer asks you to sign in again.
- A conversation whose Mico waits for your answer can now be deleted; deleting it cancels the
  question. Before, Delete stayed disabled until you answered.
- Archiving a conversation now confirms it with a message that names it and offers Undo, and the
  Mico leaves "Needs you" at once. Before, the sidebar kept asking for an answer until the page
  reloaded, so archiving looked like it did nothing.
- With two of your PCs online, a Mico now stays on the PC you last used it from, even after
  Mycellios restarts. Before, a Mico used on both PCs stopped answering after each update and
  its routines failed until you sent it a message from Desktop again. When no PC has been chosen
  yet, the message is translated and opens the Mico's computer settings instead of offering to
  change the model.

## [0.20.0] - 2026-11-23

### Added

- Let a Mico save to your personal memory, and forget what it saved, when you allow it.
  - Turn this on per Mico in Settings > Memory > Personal memory: "Can save new memories" and
    "Can forget what it saved".
  - Forgetting follows your approval settings, like other actions that change data.
  - It works with memory servers that offer saving.

### Fixed

- Opening a Mico's request for help on a busy computer now shows its browser tab. Before, finding
  the tab could take a few seconds too long and the whole desktop opened instead.
- While the server restarts, Desktop now waits a little longer between reconnection attempts
  instead of retrying many times a second. It still reconnects within a few seconds once the
  server is back.
- Micos using apps on your PC can now read web pages in Chrome: reading one region of a window
  returns all of it instead of stopping at the browser's outer frames, and each read waits for
  the page to finish building before answering.
- Keyboard shortcuts written as "Ctrl+L", "F6" or "Enter" are accepted instead of failing.

## [0.19.1] - 2026-11-23

### Fixed

- Opening a Mico's request for help now shows its browser tab instead of the whole desktop.
  Before, the tab view started before the control screen was ready and fell back to the desktop.
- Show a Mico's computer screen when Mycellios is served under a path such as `/agent`.
  Before, the screen stayed on "Screen not connected" because its address pointed outside the app.

## [0.19.0] - 2026-11-23

### Added

- Connect your own memory server in Settings > Memory > Personal memory. Any MCP server that
  implements the open Memory MCP profile (`memory_search` and `memory_read`) works, with OAuth or a
  bearer token. Mycellios checks whether the server is compatible and whether it allows writing.
  No Mico uses a connected memory yet; per-Mico access comes in a later release.
- The sign-in page offers "Forgot your password?". It emails a reset link, and opening that
  link lets you choose a new password and continue signing in where you left off.
- Choose which Micos can read each personal memory in Settings > Memory > Personal memory. A Mico
  with access searches that memory before each reply in your own chats and can look things up in it
  with `recall_memory`. No Mico has access until you give it, and personal memory is never used in
  messaging channels, groups or other people's conversations. Micos cannot write to it yet.

### Fixed

- Writing in a Mico conversation started by delegated or transferred work from Mycellios Desktop no
  longer fails with "Reconnect this project conversation before continuing". These conversations
  now use the Mico's own folder, like its other conversations.
- Open on a pending computer request selects the Mico’s existing browser tab and lets you take control in one click on supported computers.
- That tab now opens on its own, without loading the whole remote desktop, and sign-in windows it opens appear in front of you. Show desktop returns to the full screen.
- Creating an account with a password that is too weak now says so, instead of the general
  "Could not create your account" message.
- Mycellios Desktop work is less likely to stop while the server is busy. The server keeps more
  database connections open for the requests that keep a Desktop task running.
- Sending a message in a conversation a Mico received as delegated work no longer fails with
  "Internal server error" in Mycellios Desktop. The message now runs in the Mico's own folder,
  like the delegated work itself.
- Open on a Mico's sign-in request now shows only its browser tab on server computers; it was falling back to the whole desktop.
- If that tab is gone, Open still shows the computer so you can help, instead of only an error.
- A Mico can open its own side conversation again when message content is encrypted, and a queued
  message can be moved to a new conversation. Both failed in production because the first message
  was sealed before the new conversation's Space was known.
- Windows now shows the installer confirmation from the Mycellios window before closing for a restart. If the security check stalls, it cancels that attempt so you can retry.

## [0.18.0] - 2026-11-23

### Added

- Delete a message you sent from its menu when your private conversation is idle.
- Request context compaction from the conversation options of an idle Pi Mico chat while keeping all messages visible.
- Settings → Account has two more Mycellios API sections next to API keys. API subscription (Suscripción de la API) shows
  the Mycellios Go plan, its status, the monthly tokens and the API token balance, and opens Stripe Checkout or the
  billing portal. API usage (Uso de la API) shows the requests made with your API keys, grouped by model. Both explain how
  they differ from Billing and from what your Micos use. Links to `?settings=api-plan` and `?settings=api-usage` open them
  directly, also after signing in, and old dashboard account links now land there.
- Link or unlink Google and X as sign-in methods in Settings → Profile. The last
  sign-in method of an account cannot be unlinked.

### Changed

- Mico browser commands use a dedicated tab for each conversation on managed Docker computers.
- On phones, the workspace menu opens beside the chat list with a short slide, leaving the
  list visible. Menus and conversation switches use brief transitions and respect reduced
  motion. Options that are not available yet say "Coming soon".
- On phones, the keyboard opens only when you tap a text field and closes when you do
  something else. Unsent drafts are kept. Send, attach and dictation keep the keyboard open.

### Fixed

- A Mico working on your computer no longer stops with "Desktop execution interrupted" when the
  server answers slowly for a few seconds. Mycellios Desktop now resends its latest result until the
  server takes it, for up to about a minute and a half, instead of giving up after 20 seconds.
- A Mico that was waiting when Desktop updated, or whose tools changed meanwhile, resumes its task instead of failing with a model provider error.
- A message for a Mico on your computer no longer fails with "The operation was aborted due to
  timeout" when the server is slow to check whether your PC is connected. Before, that check gave up
  after five seconds and the message, including replies from other Micos waiting to be delivered,
  was lost. Now the message waits and tries again, without moving to a server workspace, and if your
  PC still does not answer it ends saying so.
- With two PCs connected to the same account, a Mico set to This PC now runs on the PC that holds
  its folder. Before, messages from other Micos or delegated work could run on the server instead,
  and a Mico using Codex, Claude Code or OpenCode failed with "not authorized to use the server's
  native agents" while both PCs were online. When neither PC or both hold the Mico's folder, the
  chat now asks you to send it a message from Mycellios Desktop on the PC that should run it.
- A Mico using Codex, Claude Code or OpenCode no longer moves to the server when its PC is offline
  and the server cannot run that agent for you. It shows that your Desktop is offline instead.
- Micos that work on This PC can use their tools again. Since Desktop 0.17.0, every tool call
  of a Mico running on the PC failed with "Unsupported Desktop runtime value".
- Typing in the message field on phones no longer lags: the draft is saved in the background
  instead of on every keystroke, and the field measures its height once per frame.
- Conversations open faster on phones: the next conversations are prepared before you pick
  them, even when only the current tab fits. A slow background read no longer holds up the
  others.
- A Mico on This PC can pass dates between the PC and the server. When a value still cannot
  cross, the error names its kind and where it was, so a routine's history shows what failed.
- Changing a Mico's model applies to new conversation turns. A paused turn keeps its original model and connection, and a new native session carries the conversation history forward.

## [0.17.0] - 2026-11-22

### Added

- Messages that wait while a Mico works now show in a "Waiting to send" panel that
  says why they wait: the current turn, a full set of conversation slots, a restart,
  a usage limit or a needed sign-in, or an edit in progress.
- Each waiting message can be sent into the running turn (Steer now), sent next by
  stopping the current turn (Send now), edited, deleted, reordered by dragging or with
  the arrow keys, or moved to a new conversation of the Mico with the +. A message
  being edited holds the queue until you save or cancel, also after a reload or on
  another device.
- A turn that waits for its own background commands shows "Waiting for background
  work…" with a timer.
- A Mico can send one message to up to 32 teammates at once, share up to 10 files from
  its workspace with them, answer a specific message, and say whether it expects a reply.
  When it asked several teammates, it continues once all of them have answered or were
  stopped, with every answer together and the names of anyone who did not answer.
- A Mico's chat shows "Waiting for replies" above the message box: how many answers are
  in, what each teammate is doing, and Stop for each one still working. A delegated task
  that was stopped offers Continue, Reassign and Cancel. A finished list can be hidden.
- Groups have a purpose and a lead that you choose when creating the group or in its
  settings. Messages that name nobody go to the lead, which answers or hands the request
  to the right member in the chat.
- Writing "continue" or "keep going" in a group picks up the work that stopped on the
  last request instead of starting over.
- "Send to group" on a message opens the group with that text ready to send.
- A Mico can see what its teammates are doing before it starts work, start work in one of
  its groups and get the results back in its own chat, and stop work it asked a teammate
  for when it is no longer needed.
- Settings → Account has an API keys section (Claves de API in Spanish): it shows the API base URL, creates a named key
  whose secret is shown once with a copy button, lists each key with its prefix, creation date and last use, and revokes a
  key after you confirm. The key that Mycellios Agent uses for your Credits is marked "Used by Mycellios Agent" and cannot
  be revoked there. Links to `?settings=api-keys` open this section directly, also after signing in.

### Changed

- A Mico's main chat no longer counts toward its limit of tasks at once, so it never
  waits behind side conversations; side conversations past the limit wait for a free
  slot. Native engines still run one turn at a time.
- A message sent into a running turn reaches the Mico with a short note that it adds
  to the current work, and Codex, Claude Code and ACP Micos now receive it after their
  next tool step instead of only after the turn. A running shell command moves to the
  background instead of holding the message back.
- After a turn fails on a usage limit or a needed sign-in, the queued messages wait
  for you instead of failing one after another.
- Ask aside can follow up on more of the recent questions and answers in its panel.
- Desktop uses the Mycellios bridge name while keeping older Desktop and web builds compatible.
- Messages between Micos show as folded lines ("Messaged", "Informed", "Message from",
  "Update from") that open to show the text. A teammate's quiet reply to an update folds
  under it.
- In a group, each member answers from its own view: it sees the other members' replies to
  the same message only after it has replied.
- Supermemory saves new memories under the Mycellios name and continues to find previously saved memories.
- Servers accept Mycellios sign-in and account callback links for future iPhone app updates.
- Expo notifications use Mycellios links when opening conversations.
- The mobile Conversations menu groups unread, read and archived chats, shows how many need your attention, and puts conversation actions within reach of a tap.
- Archiving a conversation can bring its memory review forward when automatic memory reviews are enabled and within your Credit limits.
- Permanently deleting a conversation also removes saved memory revisions from that conversation. Notes from other conversations stay available.

### Fixed

- Let the Windows updater retry briefly when another process has its progress receipt open.
- Switching conversations reuses recent messages while the history refreshes. The Answer shortcut opens the conversation with the pending question.

### Self-host upgrade notes

- Apply the additive migration `20261123090000_message_queue_controls` before starting
  this version. It adds the nullable `position`, `heldBy`, `heldAt` and `editDraft`
  columns to `steering_messages` and gives messages that already wait their current
  order.

## [0.16.0] - 2026-11-22

### Security

- Carry the private beta invitation through hosted sign-in so a new Mycellios account can be admitted before it opens an Agent workspace.

### Added

- The iPhone app can open Mycellios links and continues to open existing links.
- On desktop and the web, the menu of a Mico's last reply in a finished turn offers
  "Branch in new conversation". It copies the conversation up to the end of that turn,
  with its files, into a new conversation of the same Mico, which opens in a tab right
  after the one it came from. It works from the main chat and from any conversation of
  the Mico, and waits while a turn is still running.
- A branch is named after its source with a number ("Trip budget #2"), or after your
  last message when it comes from the main chat. A divider where the copy ends says
  "Branched from …" and opens the original at that point, or says that the original
  was deleted.
- The Mico's first reply in a branch knows that the earlier messages are a copy and
  that files on its computer were not rolled back to that point.
- Reactions, pins, read marks, queued messages and usage stay with the original.
  Deleting the original never deletes a branch; deleting a branch also removes the
  files copied into it.

### Changed

- Open Settings faster on Desktop and reuse the system font list during the session.
- Show layout-shaped loading placeholders across chats, the Library, tasks, schedules, usage, the Store, and Settings.

### Fixed

- Continue a Mico's task after answering its questionnaire with a fresh tool budget and the existing plan and results.
- Desktop could hang when quitting from an offline profile. It now waits for the offline notice only if it has a relay connection to release.
- Micos can spend their tool budget verifying the request and still close the work plan. Internal planning and tool discovery have their own limit.

## [0.15.0] - 2026-11-22

### Added

- In Tasks, a question also offers "Answer in the chat", which opens the
  conversation at that question. A conversation waiting for you to take over the
  computer offers "Open in the chat".
- The Tasks panel can be resized from its edge, with the mouse or the arrow keys.
  It stays at least 320 pixels wide, leaves the list at least as much, and keeps
  its width on this device.
- The Mico picker in Tasks has a search box and says when no Mico matches.
- After you start a task, the line names the Mico and the task's title. Its Open
  button starts the task right away and shows it, without waiting for the six
  seconds to undo.
- A conversation where a Mico waits for a routine result, a run or a time now shows
  an "Open waits" card: what each wait is for, when it times out, whether it is
  still waiting or already continuing, the note the Mico saved and the original
  request. "Cancel the wait" stops a wait that has not woken yet; a wait that
  already woke is never reported as cancelled. The Conversations list in the side
  panel marks conversations with an open wait.
- A Mico can list its open waits and close one it no longer needs, so that wait
  does not wake its request later.
- When a wait wakes in an archived conversation, the conversation comes back, and
  the continued turn gets the original request and the Mico's saved note again.

### Changed

- Tasks rows say how a conversation ended (Answered, Failed or Stopped). Failed and
  stopped rows are red and rows that need you are amber, always with the words too.
  Conversations a Mico opened by itself are marked.
- The empty Tasks page explains what it is for in fewer words.
- Archived tasks list the most recently archived first.
- Archiving a conversation keeps a request that only waits for a routine result,
  a run or a time, so it can continue there later. Stop still cancels it.
- For a job that should end within about 15 minutes a Mico now checks it during
  the same turn at growing intervals, and for longer jobs it saves a wait instead
  of keeping the turn open.

### Fixed

- A message sent while Mycellios Desktop is quitting or installing an update no
  longer fails with "Desktop execution interrupted; check existing results before
  retrying". Desktop now tells the server it is going offline, so the message runs
  as it would with the PC offline. If the PC goes away before it receives a
  message, the message is tried again instead of being reported as possibly half
  done, and the chat says the PC is offline if it has not come back.
- A conversation that has not started yet is listed under Waiting instead of To
  continue.
- A conversation that failed stays under Needs you, with its reason, even when a
  background step ran after the failure.
- Conversation tabs could look empty while the same history was requested twice and slow reads were retried. Tabs now reuse their previous messages when reopened and show loading during the first read.

## [0.14.0] - 2026-11-22

### Added

- A Mico can look through all of its conversations: in its main chat or a side
  conversation, search_history without a query lists the main chat and the side
  conversations (archived ones too) with their state and latest request and reply,
  and a search covers this conversation, the main chat and the newest side
  conversations, naming the conversation of each match. read_history reads any of
  them by its taskId.
- A Mico can pin a message in its own conversation for you, for example a final
  draft. Its pins show "Pinned by" with its name, count toward the 100 pins of a
  conversation, and you can unpin them.
- The pinned messages list can show the pins of all of a Mico's conversations.
  Opening one from another conversation opens that conversation, restoring it if
  it was archived, and jumps to the message.
- Each chat has a "Search messages" box that jumps between matches with Previous
  and Next.
- Sidebar search also finds messages in a Mico's side conversations and opens the
  right conversation, and its results can be narrowed to Messages, Micos, Groups,
  Files or Routines.
- A Conversations pane in the chat's side panel lists a Mico's open conversations and the draft
  with their state and time, and shows how many are waiting for you. A conversation opens in the
  chat or beside it, where you can read it, answer its questions and write to it.
- Questions, approvals and takeovers from a Mico's conversations also appear in its main chat.
  Answering a question or an approval there answers it in the conversation; once answered
  anywhere, it disappears everywhere.
- A Mico in the sidebar can be expanded to show the conversations that need a look and the most
  recent ones. Resting the pointer on a Mico shows its conversations.
- The sidebar shows how many replies are unread in a Mico's main chat, and a separate mark when
  only its conversations have new replies.
- A "Needs you" group at the top of the sidebar lists the Micos waiting for an answer, a review or
  a takeover, only while something waits.
- A view menu next to the sidebar search filters chats (Micos, groups, unread, working, folders),
  sorts them by recent activity on request and marks everything as read. The default order does
  not change.
- In a long chat, a banner says how many messages are new, with Jump and Mark as read.
- Notifications say why work stopped: a message or routine that could not start,
  a helper or teammate that failed, a usage or credit limit, and a provider that
  needs you to sign in again. With previews off they still show only fixed text,
  never the Mico's name or the reply.
- Answering a question, approval or takeover on one device closes its
  notification on your other devices that get background web notifications or
  use the Android app. iPhone and iPad keep theirs until opened, because Apple
  requires every push to show an alert.
- Settings > Notifications has a "Replies in task conversations" switch for all
  your devices. It is on by default; turned off, a Mico's own task conversations
  stop alerting when they finish or fail, while questions, approvals and routines
  still alert.
- Both pause controls offer 15 minutes, 1, 3, 8 or 24 hours, or until you turn
  notifications back on.

### Changed

- Mark as Read on a Mico in the sidebar also reads its conversations. Mark as Unread makes its
  newest reply unread again.
- A reply to another Mico's message or delegated task no longer plays a sound or
  sends a notification. It still counts as unread, and its questions, approvals
  and failures still alert.
- A group notifies once per request, when its last member finishes with unread
  replies, instead of once for every member.

### Fixed

- Muting the current server "Until I turn it back on" is saved instead of being
  rejected as longer than seven days.
- A Windows update that was interrupted while installing no longer leaves Mycellios
  Desktop unusable. The next installation restores the previous version first and
  then continues. Before, every later installation stopped at once.
- Keep the faster GitHub download available when recent Desktop releases include many assets.

### Self-host upgrade notes

- Apply the additive migration `20261122200000_message_pin_authors` before starting
  this version. It adds a nullable `pinnedByBotId` column and two indexes to
  `message_pins`; existing pins stay your own pins.
- Apply the additive migration `20261122230000_notification_requests` before
  starting this version. It adds a nullable `sentAt` column to
  `web_push_deliveries` and a system-only `notification_requests` table; older
  services keep delivering notifications without them.

## [0.13.0] - 2026-11-22

### Added

- When a routine runs in its own conversation, the Mico's main chat now shows a short line such
  as "Morning brief ran · Open" that opens that conversation. Several runs of the same routine
  in a row share one line ("3 runs of Morning brief") that lists them when you open it.
- A routine can mark its own run as failed and say why, for example when a site it checks asks
  for a new login. The reason shows in the run history and in the failure notice.
- The routine run history labels each run by what started it (schedule, change, you, a local
  script, a chat mention, a webhook, GitHub or an automatic retry), shows runs with nothing new,
  runs that started late, and how many earlier runs did not happen and why. It loads 100 runs
  at a time instead of 20.
- When a routine pauses itself because its job is done, it says so, and the routine shows
  "Paused by its … run".

### Changed

- A routine run with nothing new no longer marks the Mico's main chat unread, changes its
  preview or moves it up the list; its line in the main chat says "nothing new". A Test or Run
  you start, or a routine you mention in chat, always answers.
- A routine's conversation now follows the routine's new name unless you renamed the
  conversation yourself, comes back from Archived when the routine runs again, and is archived
  (with its history) when you delete the routine.

### Self-host upgrade notes

- The `20261122180000_routine_run_markers` migration adds columns to `runs` (`quiet`,
  `missedRuns`, `missedReason`) and `routines` (`pausedByRunId`, `pausedByRunAt`). It is
  additive with constant defaults and rewrites no table; older releases ignore the columns.

## [0.12.0] - 2026-11-22

### Added

- Each conversation tab of a Mico now has a menu to open it, close it, close the other tabs or the
  tabs to its right, rename it, archive it and delete it. Archive stops the conversation first.
  Delete hides it at once and offers Undo for a few seconds; it waits while the conversation still
  works, and on a phone it asks first.
- Conversation tabs and the Conversations list show whether a conversation is working, waiting in
  line, waiting for you, failed or has a new reply. The list puts the most recently active
  conversations first with their time, and the Conversations button shows a dot when a reply
  arrives in a conversation without a visible tab.
- Keyboard and mouse shortcuts for conversation tabs: Delete or Backspace and a middle click close
  a tab, F2 or a double click renames it, Alt+Shift+Left/Right moves it, Ctrl/Cmd+Shift+O starts a
  new conversation and Alt+Shift+Down/Up go to the next or previous conversation. Tabs can also be
  dragged into a new order, which is kept on this device.
- A conversation that a Mico opens by itself appears as a new tab at the end, without leaving the
  conversation you are in, and says that the Mico opened it. You can rename or delete it like
  your own.
- "New conversation" in a Mico's menu in the sidebar, and conversations of the same Mico can be
  mentioned with @ in a message, which then shows a button to open them.
- A conversation whose last turn failed shows the error until its next turn.

### Changed

- The + button now opens a draft tab. The conversation is created when you send its first message,
  so closing the draft leaves nothing behind, and its unsent text is kept per Mico, also after a
  reload. Before, + created an empty conversation at once.
- Choosing an archived conversation in the Conversations list restores it and opens its tab, and a
  tab closes when its conversation is archived or deleted on another device, coming back when it
  is restored.
- When the header is narrow, the conversation tabs become a switcher with the current title, and
  only the list button when it is very narrow. The Conversations button is hidden while a Mico has
  no conversations.
- Older messages of a conversation now load by themselves when you scroll near the top, keeping
  your place.

## [0.11.0] - 2026-11-22

### Added

- The server can now archive a Mico conversation from any device, restore it, and delete it with
  a 6-second Undo. A conversation is never deleted while it works, and the main chat can never be
  archived or deleted. Each conversation also reports whether it is working, waiting for you or
  finished, how its last turn ended and its last error.
- A Mico can open its own side conversation for a separate job, such as drafting and following
  a forum thread, and keep talking with you in its main chat. The job appears as its own
  conversation, and when it finishes a folded "Update from" note arrives in the main chat with
  the result and a link to that conversation; the Mico then tells you the result. A Mico can
  have up to 8 of these jobs unfinished at once, and it can send a job more instructions or
  close it.
- When you stop one of these jobs, the Mico learns that you stopped it and does not start it
  again unless you ask.
- A Mico can read a conversation it opened from its main chat to find more detail.

### Changed

- The Conversations list of a Mico now marks routine, workflow and delegated threads with a
  short label, and shows conversations archived in Tasks in their own Archived group at the end.
  Only conversations you started can be renamed there.
- A new Mico now greets you in its chat with one question: it says who it is and offers three
  first tasks that fit its role, and you can pick one or write your own. This also happens for
  your first Mico, for the Micos of a team you set up and for Micos that another Mico creates.
- Archiving a conversation in Tasks now stops it first and then archives it. Before, Tasks asked
  you to stop it yourself.
- Writing in an archived conversation from Tasks now brings it back with all its messages. Before,
  Tasks asked you to restore it first.
- A new conversation takes its title from the first line of your first message, up to 120
  characters. Before, it joined the whole message and stopped at 80 characters.
- A conversation title can have 1 to 120 characters on one line, and a title you set is never
  replaced by an automatic one.
- OpenRouter requests now name Mycellios as the referring site, and the Agent docs link to this
  repository instead of the former upstream project.
- Each finished job starts a turn in the Mico's main chat, which uses Credits like any other
  turn.

### Fixed

- Opening a task conversation in a Mico tab now marks it as read, as the main chat does. Before,
  its new replies stayed unread in Tasks until the window lost and regained focus or another
  reply arrived.
- A Mico can now find and reread earlier messages of a task conversation with its history tools.
  Before, searching the history of a task conversation found nothing.
- Writing to an archived conversation from its Mico tab now brings it back to Tasks, with all its
  messages. Before, it stayed archived while the Mico worked on the new message.
- Screens, messages and setup text that still showed the former upstream product name now say
  Mycellios.
- A Mico created by another Mico no longer opens to an empty chat with only a "Created by"
  notice.
- A Mico created before you chose a model no longer stays silent: its welcome starts the next
  time you open its chat with a model ready.
- Windows updates install in about a minute. Mycellios now quits,
  installs and reopens without copying or scanning its files first: the installer already
  keeps the previous version and puts it back if anything fails, and never touches your data.
- On Windows, opening Mycellios while an update is still installing no longer breaks the
  update. The app now says the update is in progress and closes, and the installer reopens
  it when it finishes.
- On Mac, Restart to update now replaces the app and opens the new version by itself instead
  of leaving the disk image for you to drag. If the app cannot replace itself (for example
  without write access to Applications), it opens the disk image as before.
- Mycellios Desktop is smaller. The built-in local server no longer ships type definitions,
  TypeScript sources or test and build tools that it never runs.
- Pausing Generate AI always works. A failed update or settings command on the computer no
  longer leaves the control stuck on "Could not confirm contribution", and a click on a
  running contributor now sends a new pause instead of only checking again.

### Self-host upgrade notes

- The `20261122120000_thread_lifecycle` migration adds nullable columns, checks and indexes to
  `threads` and copies the archive mark of each Tasks entry to its conversation. It changes no
  existing column, so the previous release keeps working if you roll back.

## [0.10.0] - 2026-11-22

### Changed

- Micos you create in Desktop now work on your computer by default, each in its own folder.
  Micos created on the web or mobile keep their own private workspace on the server. You can
  still change where a Mico works in its settings.
- When a Mico set to This PC gets a new message while the PC is offline, the chat now says that
  the message runs on the server, without the PC's files.
- New Micos that work on This PC keep their files in a folder you can find, named after the Mico,
  under Mycellios/Micos in your home folder. Mico settings show where it is and open it. Micos that
  already work on this PC keep their files where they are.

### Fixed

- The This PC setting now says what really happens when the PC is offline: a new message runs
  on the server, without the PC's files, and work already running on the PC stops.
- A Mico with its own server computer no longer fails with "Computer limit reached" when another
  Mico in the same space left its computer running. An idle computer is put to sleep, with its
  files saved, so the new one can start. Computers that are working keep running.

## [0.9.1] - 2026-11-21

### Fixed

- Long Mico tasks on your computer with many screenshots or images no longer stop with
  "Desktop execution interrupted". The oldest images are left out of the request when the
  conversation gets too large for the connection; the latest ones are kept.
- On a Mac, a Mico task on your computer no longer stops with "Desktop execution interrupted"
  while you use another app. Mycellios now keeps macOS from pausing it until the task ends.
- A Mico working on your computer no longer stops with "Desktop execution interrupted" when
  several of its steps, or a routine of the same Mico, run at once. It now waits for the
  computer to have room instead of giving up.
- Desktop no longer refuses to send messages to a Mico that has its own server computer
  ("The workspace response did not match this Mico"). Those messages now run on the server,
  as they do on the web, without connecting your PC.

## [0.9.0] - 2026-11-21

### Changed

- Windows updates download only what changed: Mycellios reuses the parts of the installer it
  already has and fetches the rest, falling back to a full download whenever that is not possible.
- The Windows installer is about 40 MB smaller and the installed app uses about 200 MB less disk:
  it no longer ships the debugging maps of its bundled libraries.

## [0.8.1] - 2026-11-21

### Fixed

- When the server cancels a step running on your PC, Mycellios Desktop now stops that step
  instead of finishing it unobserved and resending results the server no longer accepts.
- A chat now says "Working in another conversation…" when its Mico is busy in another of its
  conversations, instead of showing nothing while the sidebar says it is working.
- Desktop updates download much faster: Mycellios now fetches the installer from the release's
  download network, falling back to the website copy of the same verified file.
- Updates on slow connections no longer fail after 15 minutes; a download is only abandoned when
  it stops receiving data.

## [0.8.0] - 2026-11-21

### Added

- The model picker lists new models from every connected provider as soon as they are released,
  without waiting for a Mycellios update. Recent models carry a New label, and earlier models of
  each provider fold under Older models; a search still finds every model.
- Micos can watch public videos. Paste a YouTube, TikTok, Instagram, Facebook, Vimeo or X link
  and ask for the highlights: the Mico reads the title, description and captions and looks at
  still frames. Without captions, it transcribes the audio when speech recognition is set up in
  Voice settings.
- Build an app with a team of Micos. In the app editor, choose "Construir con equipo", pick
  teammates and send the prepared request: the app's Mico splits the work and reviews it. While
  they work, the private preview shows each Mico's named cursor at the part it is editing and
  how many are building.
- A server can now require a newer Mycellios Desktop. When the installed app is older than the
  server's minimum version, a full-screen notice offers to download and install the update; "Not
  now" hides it for an hour so you can finish unsaved work first.
- On Windows, Micos can use the apps on your PC: they read your open windows and press buttons,
  choose menu items and fill in fields, without needing a vision model. Turn it on in Settings >
  Computer use. Each action asks for your approval, and Micos never control Mycellios, password
  managers or system security prompts.
- Share what your Micos make with anyone. Open a file in the Library and choose Share to get a
  link that opens that version without signing in. Newer versions stay private until you share
  them, and Stop sharing turns the link off for everyone.
- Close a Mico's browser sessions from its Computer settings. The Mico is signed out of every
  website and its next task starts with an empty browser. Your own PC's browser is not touched.

### Changed

- "Use free models" now always starts on Mycellios Free, served through AntSeed. When no free
  AntSeed route is available it says so instead of switching to OpenCode's free models or another
  free model.
- Mycellios is now published under the PolyForm Shield License 1.0.0: you can use,
  modify and share it, but not to build a competing product. Earlier versions keep their
  original licenses, and code from other projects keeps its own.

### Fixed

- Tools from remote MCP servers can now take up to two minutes to answer. Before, a
  slow answer was cut off after 30 seconds, the same limit used for connecting.
- Show newly released ChatGPT models in the model picker. Before, a ChatGPT subscription only
  listed the models that an older Codex release supported, and some showed their raw id and no
  image support.
- Restarting to update on Windows shows a progress window as soon as Mycellios closes, instead of
  leaving the screen empty until the installer starts. The update also finishes faster, because it
  no longer backs up development source copies.
- An update no longer fails when Windows keeps one of the app's saved files busy for a moment
  after it closes.
- Mycellios removes old update downloads and backups after an update, instead of keeping every
  installer it has downloaded.
- The usage indicator keeps a ring for each connected subscription while its quota is being
  checked, so accounts no longer disappear and reappear in the sidebar.
- Right-clicking in the desktop app now opens a menu to copy an image, a link or selected text,
  and to cut, copy and paste in text fields.
- Micos that use a Claude subscription no longer fail on newer Claude models with "Claude Code
  version too old". Mycellios now identifies with the current Claude Code release.

### Self-host upgrade notes

- The WhatsApp linked-device connector stays off until the API runs with
  `MYCELLIOS_WHATSAPP_DEVICE_ENABLED=true`. Apply the database migrations first.
  Desktop release builds do not include the WhatsApp runtime yet, so linking a number
  is not available in the published app.

## [0.7.0] - 2026-11-20

### Security

- Desktop's PC command executor now accepts connections only from this computer. Before, other
  devices on the same network could reach it, although they still needed its private key.
  Installations that still use the older Docker setup keep the previous behaviour.
- The local Desktop server rejects requests addressed to any name other than this computer, which
  blocks web pages that try to reach it through DNS rebinding.
- Account actions refuse requests that the browser marks as coming from another site, in addition
  to the existing cookie protection.
- Desktop now protects the local server's identity, which holds the local database password and the
  key that encrypts saved conversations, with the system's secret store: Windows DPAPI, the macOS
  Keychain or the Linux keyring. Before, it was a plain file in the profile folder. Existing
  installations are converted on the next start without changing any data. On Linux without a
  keyring, the key stays in a file only your user can read, as before.

### Added

- With "Show a plan before long tasks" on, a Mico shows its plan in a card with Start and
  Cancel before a long task. Without an answer it starts by itself after 10 seconds; the
  setting can change the wait (5 to 60 seconds) or make it always wait for you.
- While a Mico works, its task list stays open and updates with each step.
- With developer mode on, the Mycellios Dev entry shows its state: the current step and
  elapsed time while it prepares, and "Mycellios Dev is running" once it is open. A stop
  button ends it, and a logs button shows its recent output.
- Generating an image in a chat now shows a card straight away, in the shape the Mico
  asked for, with a moving dotted canvas while the picture is made. The finished image
  replaces it at its real proportions, with its size, the prompt and buttons to download
  it or open it full size. A failed or stopped generation stays visible on the card with
  the reason.
- Micos can ask for a square, portrait or landscape image.
- A Mico that edits an app can hand parts of it to other Micos: the teammates it delegates
  to can read and edit the same app draft, and Micos working on different files of the app
  can save at the same time without overwriting each other. Publishing still needs your
  explicit action.

### Changed

- Micos answer in short chat messages: the result first, in about 60 words, without run
  numbers, hashes or logs unless you ask for them.
- In the natural response style, a chat turn shows the Mico's short notes between steps,
  one folded steps line and then the complete answer, instead of an answer that grows
  while it streams. Repeated or empty notes no longer appear, and progress notes on long
  tasks have no message actions. Classic keeps the earlier view.
- A Mico that delegates work tells you the outcome in its own words instead of forwarding
  the other Mico's report. Delegated work answers with a short status, result and evidence.
- Several messages in a row between Micos fold into one "N messages with …" line.
- A Mico's task list shows as a folded "{done} of {total} tasks done" line above its answer.
- Notifications show the first whole sentences of a reply, and unfinished tasks or short
  readable errors get a clear message instead of a generic error.
- A finished reply over 20,000 characters shows its beginning with "Show full message".
- "Use free models" starts new accounts on Mycellios Free, which spreads conversations over
  every free model Mycellios has checked can use tools, and moves on by itself when one stops
  being available. It never falls back to a paid model: when no free model is available, it
  says so and leaves the subscription option open.

### Fixed

- Image generation through Codex works on Windows again. Before, Codex refused to start the
  image session there, and every request failed with a generic error. When the ChatGPT plan
  behind Codex reaches its usage limit, the Mico now says so instead of a generic failure.
- Opening Mycellios Dev for the first time no longer stops after 10 minutes while it
  installs dependencies, which made every attempt start the installation again.
- Opening Mycellios Dev again from the same chat while it prepares joins that launch
  instead of failing.
- Mycellios Dev no longer reinstalls a checkout's dependencies only because Desktop and the
  terminal use different patch versions of Node.

## [0.6.0] - 2026-11-19

### Added

- Hifa Store app owners can let their app save each visitor's own data (for example
  a project's settings) in their account. The app never sees who the visitor is,
  each person only sees their own data, and the app's card shows that it can save.
- Hifa Store app owners can let their app download the files it creates, such as an
  exported video. Apps without this permission still cannot download anything.
- The app editor keeps the last 50 versions of each draft, including your Mico's
  edits, under "Historial de versiones". Restoring one makes it a new draft version
  and never changes the published app.
- Hifa Store apps can ask to keep large files for each person, such as videos or
  images. This stays unavailable for now: the editor shows it as "No disponible
  por ahora" and nothing can be uploaded until a server operator turns it on.
- New accounts start with one question: use free models, or connect your ChatGPT or Claude
  subscription. Free models open your team on a free Mycellios model. Without a Mycellios
  account they use OpenCode on this computer, and the team still opens if neither is available.
- The subscription step lists Codex, Claude Code and OpenCode installed on this computer
  next to ChatGPT and Claude sign-in.
- The rail shows a usage ring for each connected account that reports its plan limits, such
  as ChatGPT and Claude together, instead of only one.

### Changed

- Hifa Store apps can play video and audio that they include or create in the
  browser. Before, any video in an app stayed blank.
- Settings switch sections without delay. The app behind the full-screen Settings panel no longer
  redraws on every click.
- The bottom of the left rail now shows, from top to bottom: usage, Hifa Store, Help, Settings and
  your server. Sign out is in Settings > Profile and connected apps are in Hifa Store > Integrations.
- Startup, background and keep-awake options have their own Settings section, "Application
  behavior", under the new "This computer" group. "Account" groups Profile, Billing and Mobile
  connection.
- Setup screens use one simpler layout: a centered title, grouped choices and one main button.
  The step-by-step team questions are no longer part of first run.

### Fixed

- A Mico working on your PC no longer stops when its workspace holds a large file. Its
  workspace now belongs to the PC: Mycellios only copies the saved files into a new PC
  workspace, sends large files in verified pieces, and never copies `.git`, `node_modules`,
  `.env` files, private keys or archives between machines.
- If preparing the Mico's computer fails after the task reached your PC, the chat now says
  why, instead of retrying it and showing a misleading "connection changed" error.
- Desktop no longer reports finished operations as interrupted.

### Self-host upgrade notes

- Apply the database migrations `20261118170000_hosted_web_data` and
  `20261118190000_hosted_web_snapshots` before starting this version.
- Apply the database migration `20261118210000_hosted_web_files` before starting
  this version. Large app files stay off unless you set
  `MYCELLIOS_HOSTED_WEB_FILES_ENABLED=true` and configure object storage
  (`OBJECT_STORAGE_*`); they are never stored on the server's local disk.
  `MYCELLIOS_HOSTED_WEB_FILE_MAX_MB` and `MYCELLIOS_HOSTED_WEB_FILES_QUOTA_MB` can
  lower the limits of 25 MB per file and 250 MB per person per app.

## [0.5.1] - 2026-11-18

### Fixed

- Use each Mycellios model's own context window and output limit. Before, DeepSeek and other
  AntSeed models shared the network's smaller default window, so a Mico with computer tools
  could stop with "This model's context window is too small".

## [0.5.0] - 2026-11-18

### Added

- The sign-in page says how your data is used and links to the Terms of Service and the
  Privacy Policy, now published as drafts at /terms and /privacy.

### Changed

- What's new shows every version since your last update, grouped into New, Improved and Fixed.
  Long fix lists start closed, and the dialog links to the full changelog.
- The chat list on narrow screens uses smaller avatars and names.

### Fixed

- Restart in the update notice now restarts Mycellios right away instead of leaving the
  update waiting. Running local tasks are saved and resume after the restart; unsaved
  changes and calls still ask you first.

## [0.4.0] - 2026-11-17

### Added

- Ollama Cloud preset in Models settings on web and mobile, using an OpenAI-compatible connection with model discovery and no deployment configuration.
- Bot computer homes can live in any S3-compatible bucket instead of only on the server's disk: set `OBJECT_STORAGE_BUCKET` and its connection settings on the API and worker. Homes are encrypted on the server before upload with a per-home key, each saved revision is a single object, and deleting a bot or space makes its stored home unreadable at once. `home-storage migrate` uploads existing homes and verifies each one. Without the setting, homes stay under `DATA_DIR` as before ([self-hosting](docs/self-host.md#bot-homes-in-object-storage)).
- Stdio MCP servers can connect with OAuth from the MCP servers settings. Mycellios runs the authorization against the provider you name (for example Google), stores the grant encrypted, refreshes it, and passes it to the process through environment variables (`{{oauth.access_token}}` and similar references) or through credential files written to a private temporary directory, so packages that expect a browser login or a token file run unattended. Any client can also limit the scopes it requests.
- Stdio MCP servers can be given environment variables when added in **MCP servers**, under **Advanced**. Values are stored encrypted, like the other server credentials, so API keys a local server reads from its environment no longer have to be pasted into a chat. The form's secret fields no longer invite the browser to fill in a saved password.
- Honcho memory can read an existing Honcho user peer. After entering the workspace another Honcho app already uses, a Space can name that app's user peer under User peer, and recall then includes what Honcho already knows about the user. Mycellios only reads that peer through Honcho's chat; it never creates it or writes conclusions to it.
- Remote MCP servers whose OAuth provider does not offer dynamic client registration can now be connected: enter a client you created in the provider's console under **Advanced** when adding the server, and allow the **Redirect URI** shown there. The client is stored encrypted, its secret is never returned, and it survives **Disconnect**; switching to a different client drops the current grant.
- The web app installs as a PWA on phones: Android Chrome offers a real install prompt, the app shell and its assets are cached so an installed app opens offline (showing its reconnecting state), and a new deploy takes over on the next launch or reload. On iOS the installed app runs full screen and keeps content clear of the notch and home indicator. Electron and dev builds never register the service worker, and API, RPC and screen traffic always go to the server.
- Self-hosted deployments can run multiple Telegram bots, for example one per space, using `TELEGRAM_BOT_TOKEN_<NAME>` and `TELEGRAM_WEBHOOK_SECRET_TOKEN_<NAME>` pairs.
- Railway computers can start in a chosen region. Set `RAILWAY_SANDBOX_REGION` to keep them near the API instead of Railway's default region, so each command, click, and screenshot avoids a cross-region round trip. Unset, nothing changes.
- A ```mermaid block in a bot's message is drawn as a diagram, on the web, in the desktop app and on mobile, in the app's light or dark palette. Source Mermaid cannot draw stays a code block, and a block the bot is still writing reads as code until it is complete. On the web, Mermaid loads only when a message contains a diagram, and a diagram's source can be copied. The mobile app draws diagrams with Mermaid served by your own server (`/api/v1/assets/mermaid.js`), so an older server keeps showing code blocks.
- A routine can run on its own model and thinking level, picked in the routine editor. Left on the bot's model, nothing changes. A run keeps the model chosen when it was created, so editing the routine afterwards cannot move a waiting run, and a later resume does not treat the model an attempt recorded as that choice. Webhook, GitHub, and message deliveries use a routine model when every routine in that delivery chose the same one, including when the delivery has to wait for the bot to finish.
- The deployment-wide default model can run on Amazon Bedrock without a key. With `PI_DEFAULT_CREDENTIALS=host`, `PI_DEFAULT_PROVIDER=amazon-bedrock` and `PI_DEFAULT_MODEL` set, a deployment whose host has an AWS role (an ECS task, IRSA or EC2 instance role) counts as having a default model, and runs use those credentials instead of a stored Bedrock API key.
- Voice mode: spoken replies, hold-to-talk dictation, and half-duplex calls with ElevenLabs, OpenAI, Cartesia, or Fish Audio.
- Desktop owners using Docker can opt into running bot shell commands directly on their computer. This grants access under the owner's OS account; see [computer providers](docs/self-host.md#choosing-a-computer-provider).
- GitHub Copilot and SuperGrok / X Premium sign-in for model access.
- Spawn peer bots (each with its own thread and computer) and short-lived in-thread subagents.
- ChatGPT Plus or Pro sign-in for model access.
- Mobile: point the app at a self-hosted API origin, a native iOS inbox, and take control of the live desktop.
- Provider-neutral integrations: managed apps through Composio or Pipedream Connect, plus encrypted user-installed Treg, HTTPS MCP, and OpenAPI tool sources on web and mobile.
- Disconnect connected Composio plugins.
- Routines in plain language instead of raw cron.

### Changed

- Mobile routine and connector mention suggestions load only when requested, with bounded routine-request concurrency.
- MCP result truncation no longer allocates an encoded copy of the full oversized result.
- Sitemap filtering reads blog category counts only for category URLs, without caching content across builds.
- Linux idle probes inspect background-work descriptors in one process. Browser shutdown polls the selected browser and checks for a replacement before clearing lock files.
- Browser unit tests use jsdom's isolated local storage on Node 26 instead of inheriting the host storage global.
- The production and source-checkout Compose stacks run Postgres 18 instead of 16. An existing install runs `infra/compose/upgrade-postgres.sh` once ([upgrading to Postgres 18](docs/self-host.md#upgrading-to-postgres-18)): it copies roles, passwords and databases to a new volume, checks grants, row-level security and row counts, and leaves the Postgres 16 volume as it was for rollback. Until then the new database container refuses to start on the old volume instead of starting empty, and production deploys stop before replacing anything. The published-images stack and the desktop app stay on Postgres 16.
- A bot's Model field on the web and in the mobile app, and the mobile model settings, now mark models that cannot read images, as web Settings already did. Moving a bot to a text-only model is no longer a silent loss of image reading.
- Message bubbles in the web/PWA transcript use more of a wide window's width (70%/74% caps raised to 84%/88%, still leaving room for the hover-actions gutter), instead of leaving a quarter to a third of a long message's row empty.
- Every run's system instructions now state the current date and time (UTC), so bots judge deadlines, recency and scheduling from the real present instead of guessing it from training data or quoted timestamps.
- Connect Slack, WhatsApp Business Cloud, or Telegram DMs to a bot from Messaging settings, alongside iMessage/SMS. Each app can use a different bot. Group conversations remain iMessage-only.
- Model picker includes Grok 4.6 (xAI) and Ox Alpha Free / GLM-5.3 (OpenCode Go).

### Removed

- Nonfunctional Grant folder picker in the desktop app.

### Fixed

- Mobile threads now show work started by another client as soon as the run starts, without hiding waiting runs or another group member's error.
- Mobile chat and call subscriptions reject oversized event frames and release their readers after cancellation or connection failure.
- Thread snapshot recovery replays durable events instead of retaining their payloads in memory, without repeating notifications already delivered. Late voice-call snapshots no longer replace newer work or a replacement call.
- The offline installer now rejects missing local inputs without downloading files or starting services.
- Development backups use private permissions. Restore validates files before importing SQL, replaces the saved data tree instead of merging it, and preserves the previous tree for recovery.
- Gemini runs could fail with "Function call is missing a thought_signature" after earlier tool calls in the same turn lost their signature on the way back to Google. Every Gemini request now carries the original signature when one is usable and Google's documented placeholder otherwise.
- Images and files a bot attached to its reply in a Telegram chat were dropped, so only the text arrived. They now follow the text as their own messages: PNG, JPEG, GIF and WebP images under 10 MB as photos, anything else up to 50 MB as a document. A file that still cannot be sent after its retries is replaced by a short note naming it, and the text is never sent twice. Other chat apps still receive the text only.
- Self-hosted stacks behind a reverse proxy on the host gave every user one shared sign-in rate limit, so ten failed sign-ins anywhere locked everyone out for 15 minutes. If `TRUSTED_PROXIES` is unset, the API in a container now trusts loopback and the stack's own networks. Outside a container it trusts loopback only. Each client gets its own limit again, and bot computers still cannot choose their address.
- Upgrading a stack installed before restricted computer egress existed stopped its Docker computers from starting until the host firewall rules were installed. The updater now also adds a missing `POSTGRES_APP_PASSWORD` before it recreates services, so the newer Compose files start.
- A Railway computer whose sandbox had been destroyed could not start again: it failed with "Railway live screen requires PRIVATE networking" instead of creating a new sandbox, because Railway no longer reports networking for a destroyed sandbox. It now starts a new sandbox and restores the portable home.
- The Amazon Bedrock model picker was missing newer models available on Bedrock: Claude Sonnet 5.5, GPT-6 Luna, GPT-6 Sol and GPT-6.1 Sol, Grok 4.7, Kimi K3, GLM-5.3, and the India (`in.`) Claude inference profiles. They are now listed with their regional and global inference profiles until the bundled provider library ships them.
- Fish Audio speech can use a model other than s2.1-pro. Each Fish connection can set Speech model in Voice settings; `FISH_TTS_MODEL` is the default only when that field is empty (unset still uses s2.1-pro). A failed speak, transcribe, or voice-list request logs the upstream Fish status and message, including when the error body cannot be read, and the message returned to the client does not include the API key.
- A picture attached to an earlier message is now visible to the bot when a later turn asks about it, for a model that can see images. Only the current turn carried its images; older turns arrived as a text marker, so the bot asked for the picture again. The most recent user turns now keep their images, within a fixed turn, byte, and per-model image budget. A turn whose pictures exceed the byte budget keeps the newest ones that fit. If an earlier picture cannot be read, its history marker says it is unavailable.
- A bot on a reasoning model could answer with "No response. Try again." on a harder question: thinking is billed against the same output ceiling as the reply, and the 4k default left nothing for the reply itself. Reasoning models now get a 32k output ceiling instead, still bounded by whatever the model itself allows.
- A newly created bot's thread opened empty and stayed silent until given real work, so a misread `title`/`description`/`instructions` went unnoticed until it cost a run. Creating a bot now queues one turn where it states how it understood its role and asks for anything it needs.
- A message sent while that introduction was still running was answered by the intro, which cannot use tools. The message now waits until the introduction finishes and is answered in the following turn, and the introduction does not send a finish notification. A reply to a message from a linked chat app still goes back to that app. Messages held from different chats, such as a group channel and a direct chat, are answered in separate turns.
- A message sent to a bot while it was working on another bot's request joined that request. The bot's answer went back to the other bot and was folded under its "Message from" line, so the person who asked saw no reply. The message now waits until that request finishes or stops for input, and is answered in its own turn in the chat.
- A message sent while one of the bot's routines (or an inbound webhook) was running in the same thread was folded into that turn as steering, so the bot answered without the conversation ("I have no earlier context"). The message now waits until that turn finishes and is answered in its own turn with the full thread. A composer reply while that run is already waiting for input still answers the ask, unless a live conversational run is active to take the message.
- Every turn failed on Claude models through Amazon Bedrock with "input_schema does not support oneOf, allOf, or anyOf at the top level": `request_secret` declares its two destinations as a root `oneOf`, and Anthropic rejects the whole request for it. Root unions in tool schemas, including ones from MCP servers, are now merged into a single object schema before they reach a provider; the executor still enforces credential or `connectionId`, not both.
- Pipedream exposed every tool of every connected app at once, so a handful of apps could fill a run's tool list. Above 20 tools the connector now offers the same lazy catalog the MCP connector uses (`pipedream_search_tools`, `pipedream_load_tool`, and `pipedream_execute_tool`), with names grouped by app.
- The Needs you computer card in a thread now includes Open, which opens that bot's computer the same way the computer panel does, including from a group member bot.
- Bots with more than 20 MCP tools failed on every Claude model behind a Claude Pro/Max/Team sign-in with "You're out of extra usage": Anthropic rejects Claude Code OAuth requests that carry a tool named `mcp_*`. The lazy catalog wrappers are now `connectors_search_tools`, `connectors_load_tool` and `connectors_execute_tool`.
- Changing a bot's model, thinking level or voice failed with a validation error once its instructions outgrew the description limit, and saving any other setting overwrote those instructions with the shorter description text. Bot settings now put the description and instructions on the wire only when that field was edited, clamped to each field's own limit.
- On macOS, the window buttons (close, minimize, zoom) now sit inside the left rail, centred on the
  top row. Before, they overlapped the rail border and the workspace name.
- On macOS, the window can be dragged from any empty part of the top bar. Before, the conversation
  tabs and the workspace name covered most of it, so only small gaps moved the window.

### Self-host upgrade notes

- Back up Postgres and `DATA_DIR` before upgrading, and store `ENCRYPTION_KEY` (and `ENCRYPTION_MASTER_KEYS`, if set) apart from them. New messages, events, memory and files are encrypted at rest with keys derived from them, and that content cannot be read without them. To roll back to an earlier release, first run `content-encryption decrypt` ([content encryption](docs/content-encryption.md#rollout)).
- Content written before this release stays in plaintext until you run `content-encryption migrate` ([content encryption](docs/self-host.md#content-encryption)); new content is encrypted from the first start. Set the new `CONTENT_ENCRYPTION=off` to store content readable instead: existing ciphertext still reads, and `content-encryption decrypt` converts it. Compose, published images and Railway default to `on`; the desktop app's **This computer** stack and local development default to `off`.
- The API and worker connect as a separate database login, `rakazo_app`, whose password is `POSTGRES_APP_PASSWORD` in `.env`. `install-images.sh`, the updater, the desktop app and `deploy-main.sh` add it when it is missing. If you upgrade a source checkout (`docker-compose.yml`) or run the production Compose commands by hand, first run `echo "POSTGRES_APP_PASSWORD=$(openssl rand -hex 16)" >> .env`. Otherwise Compose stops with `Set POSTGRES_APP_PASSWORD in .env`.
- The API and worker containers receive only the settings they read, not the whole `.env`. A setting whose name you choose, such as `TELEGRAM_BOT_TOKEN_<NAME>`, needs an [override file](docs/self-host.md#settings-with-names-you-choose). `install-images.sh` names every `.env` setting that no container receives, and layers `docker-compose.override.yml` when it is present.
- Unless `SANDBOX_COMPUTER_EGRESS` is set, Docker computers use restricted egress when the host firewall rules are installed, and open egress as before when they are not ([restricted computer egress](docs/self-host.md#restricted-computer-egress)).
- Only the deployment owner can use an OpenAI-compatible model or voice server on a private address, such as a LAN Ollama, `host.docker.internal` or a host listed in `RAKAZO_OPENAI_COMPAT_PRIVATE_HOSTS`. Other users' runs on such a connection fail with "Private model endpoints are limited to the deployment owner." Set `MCP_ALLOW_PRIVATE_ENDPOINT=true` to allow them for every user, or serve the models to everyone with `RAKAZO_LOCAL_MODELS`.
- A bot asks before fetching a site that it was not given in the run. This includes routines. Choose **Always allow** on the approval card or turn on Auto Review. Webhook runs refuse such sites.
- The web app sends a strict Content-Security-Policy, which blocks scripts that a CDN or proxy injects. Search the API logs for `csp.violation` and add the origins with `RAKAZO_CSP_SCRIPT_SRC` and `RAKAZO_CSP_CONNECT_SRC`.
- Mobile app users need to sign in again once.

### Messaging upgrade notes

- Webhooks use `/api/v1/messaging/webhook/<provider>`; the previous Sendblue path remains supported.
- Configure credentials for each messaging provider in `.env`; see [.env.example](.env.example).
- Unknown senders are ignored by default. `MESSAGING_OPEN_SIGNUP=true` restores automatic account
  creation from incoming messages and requires a deployment model key.

## [0.1.0-beta] - 2026-08-13

Initial public beta: web, Electron, and Expo clients; Pi runtime; Docker and E2B computers; plugins; one thread, computer, memory, routines, and history per bot.
