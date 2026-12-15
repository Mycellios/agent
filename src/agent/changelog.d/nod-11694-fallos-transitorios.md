### Fixed

- The headless server updater now retries a failed release check a few times and only reports a
  failure after three failed runs in a row, so a brief GitHub rate limit or network drop no longer
  raises an alert. An invalid signature or package still fails at once.
