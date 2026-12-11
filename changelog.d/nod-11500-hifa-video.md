### Added

- Hifa Store apps can now record narrated demo videos of a public website with the new `video` permission. Mycellios shows the price for every recording and asks you to confirm, and it is paid from your own Credits. An app can no longer start a paid recording by itself.
- Demo Studio is now a regular Hifa Store app published by its owner instead of a built-in page, so it appears in the Hifa Store like any other app. Where it was visible before, the owner publishes it once and shares it with the Space (see the setup notes).

### Changed

- The built-in Demo Studio card and page are removed; the `VITE_MYCELLIOS_DEMO_STUDIO` setting no longer does anything. Operators turn on recording for apps with `MYCELLIOS_HOSTED_WEB_VIDEO_ENABLED=true`, in addition to the existing demo-video and Credit media settings.
