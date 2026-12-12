### Fixed

- A Mico on OpenCode Go whose balance runs out now moves to your backup models instead of
  stopping on "reached its credit limit". Before, that refusal arrived as an authentication
  error and no backup was tried.
