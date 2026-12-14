### Fixed

- A routine that cannot finish now tells you why in plain words and with one button. If a
  connection stopped working, the notice names the service you know (for example Google Calendar)
  and offers "Reconnect Google Calendar", which opens Integrations. Before, the notice was a free
  sentence from the Mico that could name internal tools, servers or error codes.

### Added

- When you reconnect a service that a routine needed, that routine runs again right away if its
  latest run failed because of that connection in the last 24 hours. Before, it waited for its next
  scheduled time.
