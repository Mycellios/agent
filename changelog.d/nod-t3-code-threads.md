### Added

- Your Micos can list, read, message and start your T3 Code threads on a headless Linux server.
  An administrator turns it on for one system user with `mycellios-server t3 on --user <name>`
  after enabling the `mycellios-t3-bridge@<name>.socket` unit. Only Micos of the account signed in
  to that server can use it; shared Spaces and messaging channels never get these tools.
