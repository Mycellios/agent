### Fixed

- When a Mico's model is unavailable, it now moves on to the next backup model by itself
  instead of stopping to ask "Continue with backup". Daily routines no longer pile up waiting
  for an answer. You can still turn this off in Settings → Micos → Switch models automatically.
- After a usage limit (for example ChatGPT's), a Mico skips backups on the same account, which
  would be refused too, and goes straight to a backup from another provider.
- A backup that is out of credits no longer ends the turn with an error: the Mico moves on to
  the next one.

### Changed

- Automatic backups now go through all your connected providers: first the backups saved in
  Models, then one model of each of your other connections, one after another, until one works.
