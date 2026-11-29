### Added

- Apps can keep data that everyone who can open them shares, with the new shared data
  permission. Changes made by one person show up for the others within a few seconds.
  Each person also gets a private area that only they can see. The app's author decides
  which roles can read and change each kind of data, and can let only the person who wrote
  something change it. Public visitors can only read what the app makes public.
- The app editor shows how much shared data an app keeps, by collection, without showing
  its contents.
- The Mico assigned to an app can read and change its shared data when you ask, under the
  same rules, without editing the app's code.

### Self-host upgrade notes

- Apply the `20261129100000_hosted_web_docs` migration before the new release. It only adds
  a table, so the previous release keeps working on the migrated database.
