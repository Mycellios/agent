## Improved

- The chat model picker gives model names room to wrap and groups each provider's connections together. A Mico with a custom model can go back to following the general model from the same menu.
- Settings → Models shows the default model and the shared backups together. It can suggest a backup from another connection that is already included.

## Fixed

- A refused Claude subscription can use an authorized backup before the turn has acted. A provider's usage reset is respected when deciding when to try its model again.
