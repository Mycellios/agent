### Fixed

- Web calls require a fresh spoken answer to the same approval request presented in the call.
- Live calls distinguish cancelled, pending and unavailable results, and skip internal drafts when recalling prior conversations.
- Live voice releases the microphone at hang-up and waits for outstanding requests before filing the call summary.
- Live calls discard duplicate orders and stale approvals if the caller interrupts or hangs up while a request is being checked.
- Hanging up while the phone prepares dictation prevents the microphone from starting late. A cancelled turn can no longer interrupt a new one.

### Changed

- Live voice instructions now ask for the results of earlier orders during a director briefing and a separate confirmation before delegation.
