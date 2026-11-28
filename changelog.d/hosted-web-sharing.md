### Added

- Share an app privately. In the app editor, Share lets you choose who can open it: only
  you, everyone in its Space, chosen people in the Space (each one can view, use, or edit
  and publish) or anyone with the link. People you remove lose access at their next
  action. People who can edit change the app's files and publish it; its address and
  permissions stay with you.
- Apps can ask who is using them with the new `user` permission: whether the viewer is the
  owner, their role, an id that stays the same in that app, and the names of the people
  who have access. Public visitors stay anonymous.

### Changed

- Publishing a new app no longer makes it public. New apps stay private until you choose
  "Anyone with the link" in Share. Apps that were already published stay public, and apps
  that were not stay private.

### Self-host upgrade notes

- Apply the `20261128120000_hosted_web_sharing` migration before the new release. It adds
  the sharing columns and table and keeps every existing app's visibility. Rolling back to
  the previous release keeps shared apps unpublished there; only public apps stay public.
