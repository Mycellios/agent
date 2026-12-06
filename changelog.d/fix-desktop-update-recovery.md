### Fixed

- Keep a verified update ready to restart when a newer background download fails. Previously, the failure could replace the ready update.
- Show when Windows needs confirmation and keep cancelled updates ready to retry. Previously, waiting for confirmation could end with a generic update error.
- Keep the previous Mac app until the updated version opens its window. If the new app exits before startup is confirmed, restore the previous app.
