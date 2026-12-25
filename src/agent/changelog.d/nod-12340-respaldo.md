### Fixed

- The Mico continues to the next eligible backup when a provider explicitly rejects a key or reports a missing model.
- When a Mico uses its own model, automatic backups now prefer your current main model over an older choice on the same connection. Saved backups still come first and paid alternatives require permission.
- If a model uses its entire response allowance without writing anything, the Mico can try an eligible backup after its own recovery attempt.
- When the backup list is exhausted, the main Mico receives counts of failed and skipped models.
- Daily reviews now ask the Mico to check whether a task is still blocked before reporting an earlier failure.
