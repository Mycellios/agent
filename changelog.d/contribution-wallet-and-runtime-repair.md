### Added

- The credits card has a new look, a clearer "Connecting…" state and an animation when you
  start earning. A slim Low/Medium/High power bar sets how much of your PC is shared, and a small
  line shows whether the work runs on your graphics card or on the processor.

### Fixed

- Earning credits from Desktop on Windows works again: the bundled runtime now includes the
  Windows service host it needs, so setup no longer stops before the service starts.
- A Windows PC that kept its contributor identity but lost the program or its service is
  repaired in place with the same identity, instead of being stuck on "Verify this computer".
- Desktop no longer asks "Use this computer?" before granting local access; signing in on the
  PC grants it, and risky actions still ask in the chat.
