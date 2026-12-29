-- Every table below belongs to one account. Requests run as the crm_app role with
-- app.account_id set, and row level security hides every other account's rows.
-- Migrations, sign-in and sessions run as the connecting (owner) role.

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'crm_app') THEN
    CREATE ROLE crm_app NOLOGIN;
  END IF;
  IF NOT pg_has_role(current_user, 'crm_app', 'SET') THEN
    EXECUTE format('GRANT crm_app TO %I', current_user);
  END IF;
END $$;

CREATE FUNCTION current_account() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.account_id', true), '')::uuid $$;

CREATE TABLE account (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  currency char(3) NOT NULL DEFAULT 'USD',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE team (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL DEFAULT current_account() REFERENCES account ON DELETE CASCADE,
  name text NOT NULL,
  UNIQUE (account_id, id),
  UNIQUE (account_id, name)
);

CREATE TABLE role (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL DEFAULT current_account() REFERENCES account ON DELETE CASCADE,
  name text NOT NULL,
  is_admin boolean NOT NULL DEFAULT false,
  permissions jsonb NOT NULL DEFAULT '{}',
  UNIQUE (account_id, id),
  UNIQUE (account_id, name)
);

CREATE TABLE app_user (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL DEFAULT current_account() REFERENCES account ON DELETE CASCADE,
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  name text NOT NULL,
  password_hash text NOT NULL,
  role_id uuid NOT NULL,
  team_id uuid,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, role_id) REFERENCES role (account_id, id),
  FOREIGN KEY (account_id, team_id) REFERENCES team (account_id, id)
);

CREATE TABLE session (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES app_user ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE TABLE object_type (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL DEFAULT current_account() REFERENCES account ON DELETE CASCADE,
  key text NOT NULL,
  singular text NOT NULL,
  plural text NOT NULL,
  name_properties text[] NOT NULL,
  has_pipeline boolean NOT NULL DEFAULT false,
  position int NOT NULL DEFAULT 0,
  UNIQUE (account_id, id),
  UNIQUE (account_id, key)
);

CREATE TABLE property (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL DEFAULT current_account(),
  object_type_id uuid NOT NULL,
  key text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,59}$'),
  label text NOT NULL,
  type text NOT NULL CHECK (type IN
    ('text','longtext','number','currency','date','boolean','select','multiselect','email','phone','url')),
  options jsonb NOT NULL DEFAULT '[]',
  is_unique boolean NOT NULL DEFAULT false,
  is_required boolean NOT NULL DEFAULT false,
  is_builtin boolean NOT NULL DEFAULT false,
  archived boolean NOT NULL DEFAULT false,
  position int NOT NULL DEFAULT 0,
  UNIQUE (object_type_id, key),
  FOREIGN KEY (account_id, object_type_id) REFERENCES object_type (account_id, id) ON DELETE CASCADE
);

CREATE TABLE pipeline (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL DEFAULT current_account(),
  object_type_id uuid NOT NULL,
  name text NOT NULL,
  position int NOT NULL DEFAULT 0,
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, object_type_id) REFERENCES object_type (account_id, id) ON DELETE CASCADE
);

CREATE TABLE stage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL DEFAULT current_account(),
  pipeline_id uuid NOT NULL,
  name text NOT NULL,
  probability int NOT NULL DEFAULT 0 CHECK (probability BETWEEN 0 AND 100),
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open','won','lost')),
  position int NOT NULL DEFAULT 0,
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, pipeline_id) REFERENCES pipeline (account_id, id) ON DELETE CASCADE
);

CREATE TABLE record (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL DEFAULT current_account(),
  object_type_id uuid NOT NULL,
  name text NOT NULL,
  owner_id uuid,
  stage_id uuid,
  properties jsonb NOT NULL DEFAULT '{}',
  source text NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, object_type_id) REFERENCES object_type (account_id, id),
  FOREIGN KEY (account_id, owner_id) REFERENCES app_user (account_id, id),
  FOREIGN KEY (account_id, stage_id) REFERENCES stage (account_id, id)
);
CREATE INDEX record_list ON record (account_id, object_type_id, updated_at DESC) WHERE archived_at IS NULL;
CREATE INDEX record_owner ON record (account_id, owner_id);
CREATE INDEX record_stage ON record (stage_id) WHERE archived_at IS NULL;
CREATE INDEX record_properties ON record USING gin (properties jsonb_path_ops);

-- One row per value of a unique property. The primary key is what stops two
-- simultaneous requests creating the same contact twice.
CREATE TABLE unique_value (
  account_id uuid NOT NULL DEFAULT current_account(),
  object_type_id uuid NOT NULL,
  property_key text NOT NULL,
  value text NOT NULL,
  record_id uuid NOT NULL,
  PRIMARY KEY (account_id, object_type_id, property_key, value),
  FOREIGN KEY (account_id, record_id) REFERENCES record (account_id, id) ON DELETE CASCADE
);
CREATE INDEX unique_value_record ON unique_value (record_id);

CREATE TABLE history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id uuid NOT NULL DEFAULT current_account(),
  record_id uuid NOT NULL,
  field text NOT NULL,
  old_value jsonb,
  new_value jsonb,
  source text NOT NULL,
  user_id uuid,
  at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (account_id, record_id) REFERENCES record (account_id, id) ON DELETE CASCADE
);
CREATE INDEX history_record ON history (record_id, id DESC);

CREATE TABLE stage_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id uuid NOT NULL DEFAULT current_account(),
  record_id uuid NOT NULL,
  stage_id uuid NOT NULL,
  entered_at timestamptz NOT NULL DEFAULT now(),
  exited_at timestamptz,
  FOREIGN KEY (account_id, record_id) REFERENCES record (account_id, id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, stage_id) REFERENCES stage (account_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX stage_history_current ON stage_history (record_id) WHERE exited_at IS NULL;
CREATE INDEX stage_history_stage ON stage_history (stage_id);

CREATE TABLE link_type (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL DEFAULT current_account(),
  from_type_id uuid NOT NULL,
  to_type_id uuid NOT NULL,
  label text NOT NULL,
  inverse_label text NOT NULL,
  has_primary boolean NOT NULL DEFAULT false,
  UNIQUE (account_id, id),
  FOREIGN KEY (account_id, from_type_id) REFERENCES object_type (account_id, id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, to_type_id) REFERENCES object_type (account_id, id) ON DELETE CASCADE
);

CREATE TABLE link (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL DEFAULT current_account(),
  link_type_id uuid NOT NULL,
  from_id uuid NOT NULL,
  to_id uuid NOT NULL,
  is_primary boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (link_type_id, from_id, to_id),
  CHECK (from_id <> to_id),
  FOREIGN KEY (account_id, link_type_id) REFERENCES link_type (account_id, id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, from_id) REFERENCES record (account_id, id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, to_id) REFERENCES record (account_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX link_one_primary ON link (link_type_id, from_id) WHERE is_primary;
CREATE INDEX link_from ON link (from_id);
CREATE INDEX link_to ON link (to_id);

CREATE TABLE activity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL DEFAULT current_account(),
  record_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('note','call','email','meeting','task')),
  subject text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  at timestamptz NOT NULL DEFAULT now(),
  due_on date,
  done_at timestamptz,
  author_id uuid,
  assignee_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (account_id, record_id) REFERENCES record (account_id, id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, author_id) REFERENCES app_user (account_id, id),
  FOREIGN KEY (account_id, assignee_id) REFERENCES app_user (account_id, id)
);
CREATE INDEX activity_record ON activity (record_id, at DESC);
CREATE INDEX activity_tasks ON activity (assignee_id, due_on) WHERE kind = 'task' AND done_at IS NULL;

GRANT USAGE ON SCHEMA public TO crm_app;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['team','role','app_user','object_type','property','pipeline','stage','record',
    'unique_value','history','stage_history','link_type','link','activity'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY same_account ON %I TO crm_app USING (account_id = current_account()) WITH CHECK (account_id = current_account())', t);
    IF t NOT IN ('app_user','history') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO crm_app', t);
    END IF;
  END LOOP;
END $$;
ALTER TABLE account ENABLE ROW LEVEL SECURITY;
CREATE POLICY same_account ON account TO crm_app USING (id = current_account()) WITH CHECK (id = current_account());
GRANT SELECT, UPDATE ON account TO crm_app;
-- Requests can never read password hashes, and history can be added to but not rewritten.
GRANT SELECT (id, account_id, email, name, role_id, team_id, active, created_at), INSERT, UPDATE ON app_user TO crm_app;
GRANT SELECT, INSERT ON history TO crm_app;
