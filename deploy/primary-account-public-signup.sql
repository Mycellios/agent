-- Apply as the primary identity database migration owner only after verifying that
-- the identity service rejects signup requests without a valid Turnstile token.
BEGIN;

CREATE SCHEMA IF NOT EXISTS mycellios_beta;
REVOKE ALL ON SCHEMA mycellios_beta FROM PUBLIC;

CREATE OR REPLACE FUNCTION mycellios_beta.admit_public_signup()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  -- The email enrollment endpoint verifies Turnstile. Social OAuth callbacks
  -- can still sign in existing accounts, but cannot enroll a new identity.
  IF NEW.email IS NULL OR NEW.raw_app_meta_data ->> 'provider' IS DISTINCT FROM 'email' THEN
    RAISE EXCEPTION 'Create your account with email before using another sign-in method';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION mycellios_beta.admit_public_signup() FROM PUBLIC;
DROP TRIGGER IF EXISTS mycellios_beta_admit_signup ON auth.users;
DROP TRIGGER IF EXISTS mycellios_public_admit_signup ON auth.users;
CREATE TRIGGER mycellios_public_admit_signup
BEFORE INSERT ON auth.users
FOR EACH ROW EXECUTE FUNCTION mycellios_beta.admit_public_signup();

COMMIT;
