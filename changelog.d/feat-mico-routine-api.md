### Added

- Let a script or agent create and manage timed routines of a Mico with a routine token that you issue in the Mico's settings. You choose how many routines it may own, an optional name prefix, the shortest repeat, whether it may use change watches and when it expires. It only reaches the routines it created, revoking it pauses them, and your own edits are never overwritten. It is off until a self-hoster sets `MYCELLIOS_MICO_ROUTINE_API_ENABLED=true`. `mycellios-cli routine` lists, applies, pauses, resumes and deletes them.
