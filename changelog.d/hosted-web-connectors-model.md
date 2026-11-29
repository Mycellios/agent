### Added

- Apps can use your connected services with the new `connectors` permission. The app owner
  lists exactly which tools the app may call; when you use the app, it runs them with your
  own connection, never the owner's, and asks you first for each service, showing which
  tools may change your data.
- Apps can ask the Mycellios model with the new `model` permission. Each question is paid
  from your own Credits, up to 1 Credit per app each day, and the app asks you before the
  first one. Visitors of public apps never get either permission.

### Self-host upgrade notes

- Both permissions are off until the server sets `MYCELLIOS_HOSTED_WEB_CONNECTORS_ENABLED=true`
  or `MYCELLIOS_HOSTED_WEB_MODEL_ENABLED=true` on the API. The model also needs Credits
  enabled. Apply the additive `20261129100000_hosted_web_model_allowance` migration before
  the new release; the previous release ignores the new column.
