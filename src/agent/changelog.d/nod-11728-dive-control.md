### Added

- Operators can enable Lens voice and screen guidance for authenticated accounts with Credits. The session cap includes the 4% service fee.

- Mac Lens can inspect newly revealed options and look again once when it cannot find a named control.

- Lens Dev on Mac can use visible controls by name and fill empty fields in supported apps.

- Lens Dev captures once when you finish speaking and skips identical screen uploads for up to 15 seconds. Compact video and local checks after every action stay enabled.

- Lens can use the four arrow keys in a supported browser and check the screen after each move.

- In local Lens, switch between speech and typing with Ctrl/Command+D. Voice tasks see the screen after each step. Pin a marker, format or revise text and use supported shortcuts. Under More information you can enable Ctrl+Alt+Space to open the panel, or separately allow moving a selected document or media file into an existing subfolder.

- Lens in Mycellios Dev converts typed requests to speech locally without a microphone so switching from voice keeps the latest request. In compatible browsers, float the panel over your apps. Adjust pointer speed, show a short note, move supported windows or select and copy a passage in a compatible editor.
- Lens can follow longer requests while it makes progress. It checks for loops and stops when the session reaches its time or usage limit. Speak again to interrupt a voice task or press Stop without ending the session.

- Lens shows an animated pointer and marks the destination before moving or activating a control.

- In local Mycellios Dev on Mac and Windows, Mycellios Lens can act on spoken requests after you enable automatic control and share the entire screen. Moving the mouse during the animation returns Lens to view only.

- On Mac, Lens shows when it hears you, works or stalls above the active window during automatic control.

### Fixed

- Lens can open a visible image in its own tab in Chrome on macOS.

- Lens asks for a fresh decision if a new spoken command refers to a button from a previous page.

- Lens can finish a spoken command when background noise fluctuates after speech.

- Lens waits for the model to finish processing a tool result before sending a separate screen update, to prevent turn queue overflows.

- Lens checks ordinary searches locally without adding an extra silent turn to the conversation. Searches that need visual inspection still send the result screen.

- Lens separates new requests from previous actions and can recover when the model reuses an expired continuation.

- Lens distinguishes exhausted free quota from a connection failure.

- Lens detects the pause after a command over steady background noise and opens a new Chrome tab on Mac even when the preview is in front.

- Follow-up voice searches open in Chrome on Mac. Lens asks for missing flight details before searching.

- Lens on macOS shows its animated pointer, recognizes supported navigation buttons and checks their labels again before clicking.

- Mycellios Lens now cancels interrupted requests and checks that the same button or link is present after the pointer animation. Dev now allows repeated sessions without a ten-attempt cutoff.

- Lens checks the screen after each browser arrow move and reuses the Windows or macOS keyboard process for faster sequences.

- Lens uses a compact screen sharing panel with optional computer control, a speaking indicator and a retry action.
