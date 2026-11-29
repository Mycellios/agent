### Added

- The credits card has an "Automatic updates" switch for computers whose contributor runtime
  can update itself. When you turn it on, your computers install signed, verified updates
  while they are idle, instead of needing the one-time "Update this computer" step.

### Changed

- Setting up "Earn credits" in Desktop now shows each step (downloading, verifying,
  installing, linking the computer, testing the GPU) instead of a single spinner, with a
  percentage only while a download is running.
- Setup and repair ask for administrator rights only once. A computer with an older
  contributor runtime gets the automatic-update version in that same step, without a
  separate "Update this computer" prompt afterwards.
