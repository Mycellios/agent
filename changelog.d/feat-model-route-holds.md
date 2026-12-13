### Added

- When your Mico's model provider runs out of balance or limit, or is down, Mycellios now
  remembers it for a while (hours for a balance, until the reset for a usage limit, minutes for
  an outage) and starts your next turns directly on your backup model instead of failing first.
  The model is tried again on its own once its rest is over.
