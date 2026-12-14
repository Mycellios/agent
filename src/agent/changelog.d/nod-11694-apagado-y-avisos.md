### Fixed

- The headless Linux server now exits promptly when it is stopped or restarted, instead of waiting
  for the service manager to kill it, so an update no longer ends with a failed-service alert.
- The server updater no longer retries a release that did not come online on every run, and it
  reports once when a verified release has stayed uninstalled for two days.
