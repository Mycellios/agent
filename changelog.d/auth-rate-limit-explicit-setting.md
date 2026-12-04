### Added

- Self-hosters can turn sign-in attempt limits on with `AUTH_RATE_LIMIT_ENABLED=true` on a server
  that does not run with `NODE_ENV=production`. Before, the limits were only on in production mode.
