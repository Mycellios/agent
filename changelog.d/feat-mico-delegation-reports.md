### Changed

- When a Mico hands part of your request to another Mico, it now tells you once who is doing what and that it will report back, instead of going quiet.
- A Mico coordinating several teammates can share a useful partial result as soon as one of them finishes, while the others keep working.
- Each finished assignment leaves a result card in your conversation with the teammate's answer or error and a link to its conversation.
- Micos finish the whole request before stopping, put failures, skipped parts and delays first, and say what they understood (and roughly how long a long job takes) before they start.

### Fixed

- The final report after delegated work now always reaches you and sends a notification. Before, it could end with no message or a bare "done.", and the result arrived without an alert.
- A Mico that promises to report back later now sets up the follow-up or drops the promise. Before, it could promise an update that never came.
- After Mycellios cut a turn short (a tool loop, a failed compaction or a system stop), the next turn now checks what already ran instead of repeating it or blaming you for stopping it.
