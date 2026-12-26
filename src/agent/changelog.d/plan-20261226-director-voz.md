### Fixed

- Spanish speakers can interrupt a turn-based voice reply with a short command such as “espera” or “cuelga”.
- Mobile and web turn-based calls recognize Spanish farewells and wait for the spoken reply before hanging up.
- Mobile calls stop their own speech on hang-up and ignore late microphone starts and replies from a previous call.
- The mobile thread skips automatic narration of call replies, including late replies and typed follow-ups sharing the same run. A separate typed turn resumes narration.
- Web calls wait for complete playback of a plain approval before accepting a spoken decision. Requests with additional details require on-screen review.
- Live calls distinguish cancelled, pending and unavailable results, and skip internal drafts when recalling prior conversations.
- Live voice releases the microphone at hang-up and waits for outstanding requests before filing the call summary.
- Live calls discard duplicate orders and stale approvals if the caller interrupts or hangs up while a request is being checked.
- Hanging up while the phone prepares dictation prevents the microphone from starting late. A cancelled turn can no longer interrupt a new one.

### Changed

- Live voice instructions now ask for the results of earlier orders during a director briefing and a separate confirmation before delegation.
