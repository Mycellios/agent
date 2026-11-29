### Added

- In a preview build with the command sandbox, Settings → Computer has switches to restrict the
  commands that Micos run on your PC and, on macOS and Linux, to block their network access.
- In the same preview, a Mico you talk to on your PC can ask to use a password from 1Password or
  Bitwarden in its commands once you turn this on. Each use asks you in Mycellios Desktop, and
  the Mico never sees the password.
- When Bitwarden is locked, Mycellios Desktop asks for your master password in its own window
  and keeps Bitwarden unlocked for 30 minutes at most. When 1Password is locked or not connected
  to its command-line tool, Settings explains how to fix it and opens 1Password for you.

### Security

- On Windows, where the command sandbox cannot block the network, a command that must run
  without network access no longer runs at all, instead of running with network access.
