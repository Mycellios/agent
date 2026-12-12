### Fixed

- Micos' computers start again after an update. Before, a release that recreated the computer
  service kept the old container's hostname, the service could not find itself and every
  computer failed to start with "isolated Compose screens require a containerized supervisor".
