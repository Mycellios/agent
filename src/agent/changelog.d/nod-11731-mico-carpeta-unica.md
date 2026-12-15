### Fixed

- Make a Mico on a shared Linux server work in its own folder. Before, it was told that its home was the
  server account's shared home, so it could save files there and then report its own folder as empty or
  reset.
- Give Micos on Linux and macOS servers shell instructions for their real system. Before, a server using
  `/bin/sh` was told to use PowerShell.
- Show what the workspace does hold when a file or folder is not found. Micos are also told to list and
  search their workspace before they say a file is lost.
