-- specs/artifact-share-links: the release before protected links upserts artifact_shares directly.
-- This trigger rejected that write once the family had a password, so a rollback broke sharing.
-- An explicit public share from that release now gets its own random token. The protected token
-- stays in artifact_protected_shares, whose trigger and row security do not change.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

DROP TRIGGER guard_share ON artifact_shares;

COMMIT;
