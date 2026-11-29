### Added

- Self-hosted workers can summarize long conversations once they have been idle for a few
  minutes, so the next message starts faster: set `MYCELLIOS_PROACTIVE_COMPACTION=1` (off by
  default).

### Changed

- When several agent engine turns run on a PC that is low on free memory, the next one waits
  with "Waiting for this PC: it is low on free memory" instead of slowing the PC down, and starts
  as soon as another turn finishes or memory frees up. Set `MYCELLIOS_NATIVE_MIN_FREE_MB` to
  change the floor (1 GB on Windows and Linux; off on macOS) or `0` to turn it off.
- Self-hosted workers can raise the free memory a new turn needs before it starts with
  `MYCELLIOS_RUN_ADMISSION_MIN_FREE_MB`, and give each account a fair share of busy workers with
  `MYCELLIOS_ACCOUNT_RUN_SHARE` (default 8 live turns, `0` turns it off).
- Contribution setup on Windows now gives up after 45 minutes instead of 90. Runtime upgrades
  built from this release rewrite only the files that changed instead of reinstalling all of them.
