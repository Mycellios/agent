### Fixed

- Adding your own AntSeed connection no longer presets the Mycellios gateway. The form asks
  for your gateway URL and key, so the key goes to the gateway it belongs to instead of being
  rejected by Mycellios with "Invalid API key"; onboarding's AntSeed path works the same way.
- Free managed models form their own `Free` group in the Mico model picker instead of
  appearing under an `AntSeed` heading, so using the operator's free route no longer reads
  as a provider you configured.
