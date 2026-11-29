### Added

- Apps can now save themselves: with the new "save a new version of the page" permission,
  people who can interact with an app keep the page as it is now, and save a regenerated
  version as a new one. If someone else saved first, the page is told to reload instead of
  overwriting it. People who can only read see the page read-only, and a save never changes
  which permissions the app has.
