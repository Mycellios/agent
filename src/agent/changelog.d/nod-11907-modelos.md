### Changed

- Expand grouped sidebar errors to open each affected chat. Hide just those alerts from the expanded list. The full pending count is inside the overview.

- The chat model picker opens on the current provider. Switch providers with the icon bar, or choose All providers to search across connections. A Mico with a custom model can go back to following the general model from the same menu.
- Settings → Models shows the default model, ordered backups and automatic switching together. It can suggest a backup from another connection that is already included.
- When a charge is under review, an eligible Mico can continue on an included backup before any reply or action. A small notice shows the switch and the pending charge. Settings → Models also lets you authorize a different Mycellios model with one daily Credit limit shared by all Micos. Both requests may be charged.

### Fixed

- A refused Claude subscription can use an authorized backup before the turn has acted. A provider's usage reset is respected when deciding when to try its model again.
