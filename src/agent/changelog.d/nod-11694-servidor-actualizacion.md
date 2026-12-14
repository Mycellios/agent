### Added

- Headless Linux servers can now update themselves. The server package carries an updater that
  installs a newer signed release only when no Mico run is active, and goes back to the previous
  version if the new one does not come online. It stays off until a signed server package is
  published for a release and the host trusts its key.
