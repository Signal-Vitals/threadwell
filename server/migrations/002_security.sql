-- Sign-in gets its own database role, crm_auth, so the web server no longer needs the owner's rights.
-- Adds two-step sign-in and a log of sign-ins. Existing people, sessions and records are left as they are.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crm_auth') THEN
    CREATE ROLE crm_auth NOLOGIN;
  END IF;
  IF NOT pg_has_role(current_user, 'crm_auth', 'SET') THEN
    EXECUTE format('GRANT crm_auth TO %I', current_user);
  END IF;
END $$;

ALTER TABLE app_user
  ADD COLUMN totp_secret text,
  -- The last 30-second step a code was accepted for, so a code works only once.
  ADD COLUMN totp_step bigint,
  ADD COLUMN recovery_hashes text[] NOT NULL DEFAULT '{}',
  ADD COLUMN two_step boolean GENERATED ALWAYS AS (totp_secret IS NOT NULL) STORED;
-- Requests may see whether two-step sign-in is on, never the secret behind it.
GRANT SELECT (two_step) ON app_user TO crm_app;

CREATE TABLE sign_in_event (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id uuid NOT NULL DEFAULT current_account(),
  user_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('signed_in','wrong_password','wrong_code','blocked','recovery_code_used',
    'password_changed','password_reset','two_step_on','two_step_off')),
  ip text NOT NULL,
  agent text NOT NULL DEFAULT '',
  at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (account_id, user_id) REFERENCES app_user (account_id, id) ON DELETE CASCADE
);
CREATE INDEX sign_in_event_recent ON sign_in_event (account_id, id DESC);
CREATE INDEX sign_in_event_at ON sign_in_event (at);
ALTER TABLE sign_in_event ENABLE ROW LEVEL SECURITY;
CREATE POLICY same_account ON sign_in_event TO crm_app USING (account_id = current_account()) WITH CHECK (account_id = current_account());
GRANT SELECT, INSERT ON sign_in_event TO crm_app;

-- What signing in needs, across accounts, and nothing else: no records, roles or history.
GRANT USAGE ON SCHEMA public TO crm_auth;
CREATE POLICY sign_in ON app_user TO crm_auth USING (true) WITH CHECK (true);
GRANT SELECT, UPDATE (password_hash, totp_secret, totp_step, recovery_hashes) ON app_user TO crm_auth;
CREATE POLICY sign_in ON account TO crm_auth USING (true) WITH CHECK (true);
GRANT SELECT, INSERT ON account TO crm_auth;
CREATE POLICY sign_in ON sign_in_event TO crm_auth USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, DELETE ON sign_in_event TO crm_auth;
GRANT SELECT, INSERT, DELETE ON session TO crm_auth;
