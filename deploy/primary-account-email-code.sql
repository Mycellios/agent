-- Apply as the identity database owner as part of enabling email code sign-in.
-- A pending signup may still carry a password supplied before mailbox ownership
-- was established. First confirmation through the code must invalidate it.
BEGIN;

CREATE OR REPLACE FUNCTION mycellios_beta.discard_pending_signup_password()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  NEW.encrypted_password := NULL;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION mycellios_beta.discard_pending_signup_password() FROM PUBLIC;
DROP TRIGGER IF EXISTS mycellios_discard_pending_signup_password ON auth.users;
CREATE TRIGGER mycellios_discard_pending_signup_password
BEFORE UPDATE OF email_confirmed_at ON auth.users
FOR EACH ROW WHEN (
  OLD.email_confirmed_at IS NULL
  AND NEW.email_confirmed_at IS NOT NULL
  AND OLD.raw_app_meta_data ->> 'provider' = 'email'
)
EXECUTE FUNCTION mycellios_beta.discard_pending_signup_password();

COMMIT;
