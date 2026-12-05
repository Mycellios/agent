### Added

- Routines now have "If the usage limit is reached". By default, when a plan's usage limit (such as Codex or Claude Code) stops a scheduled run before it answers, the run waits for the reset and runs again, and times due meanwhile join it. You can choose to skip that time instead. The routine's history shows runs waiting for the reset and times skipped at a limit.

### Fixed

- Work waiting until a later time, such as a usage limit's reset, is no longer reminded or stopped as stuck before that time.
