### Fixed

- In Automatic mode, a Mico can try one more eligible route when both a subscription and
  the PC's signed-in assistant reach their usage limits before doing any work. This requires
  an updated Desktop. It stops if the previous request may have incurred a charge or
  produced an effect.
- If the PC disconnects while a Mico is resuming that last route, the saved turn waits for
  reconnection. Restarting Desktop on the same PC and session no longer requires a 24-hour
  wait. The Mico checks the project and permissions again before continuing.
