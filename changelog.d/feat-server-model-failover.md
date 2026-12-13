### Added

- When a Mico's model provider cannot answer (no balance or limit, rate limit, outage, rejected
  key) before the Mico has written anything, Mycellios now continues the turn on your next backup
  model from the server, even if your Desktop is an older version that cannot switch by itself.
  Each backup is tried once, and the reply says which model it continued with and what it costs.
