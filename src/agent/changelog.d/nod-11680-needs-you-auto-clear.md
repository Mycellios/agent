### Fixed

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
