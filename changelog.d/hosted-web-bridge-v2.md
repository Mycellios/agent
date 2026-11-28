### Added

- Hifa Store apps can use `mycellios.use("storage")`, `mycellios.use("files")` and
  `mycellios.use("downloads")` through a small script the app host serves at
  `_mycellios/runtime.js`. Each call returns the capability, or `null` when the app
  cannot use it. Existing apps keep working unchanged.
- The first time an app uses saved data or files, Mycellios asks you whether to allow
  it. This device remembers an "Allow"; "Not now" lasts until the app reloads.
- Open a published app on its own, without the Store around it, at `/app/run/<app id>`.
