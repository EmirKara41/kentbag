// KentBağ SQL schema, applied in order by migrateApp. Only additive changes after 001.
// Kept in TypeScript so the cloud bundle carries it.
export const migrations: { name: string; sql: string }[] = [
  {
    name: "001_init",
    sql: `
CREATE TABLE IF NOT EXISTS staff (
  user_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('center','institution','crew')),
  institution_id text,
  team_id text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((role='center' AND institution_id IS NULL AND team_id IS NULL)
      OR (role='institution' AND institution_id IS NOT NULL AND team_id IS NULL)
      OR (role='crew' AND institution_id IS NOT NULL AND team_id IS NOT NULL))
);
CREATE TABLE IF NOT EXISTS team (
  id text PRIMARY KEY,
  institution_id text NOT NULL,
  name text NOT NULL,
  on_shift boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  lat double precision,
  lng double precision,
  located_at timestamptz
);
CREATE TABLE IF NOT EXISTS request (
  id uuid PRIMARY KEY,
  reference text NOT NULL UNIQUE,
  citizen_id text NOT NULL REFERENCES "user"(id),
  client_request_id text NOT NULL,
  kind text NOT NULL,
  category text NOT NULL,
  priority text NOT NULL DEFAULT 'normal',
  description text NOT NULL,
  address text NOT NULL DEFAULT '',
  lat double precision,
  lng double precision,
  photo_ids text[] NOT NULL DEFAULT '{}',
  status text NOT NULL,
  institution_id text,
  team_id text REFERENCES team(id),
  queue_order integer,
  remaining_minutes integer,
  remaining_set_at timestamptz,
  eta_arrival timestamptz,
  eta_finish timestamptz,
  agent_reason text,
  resolution_note text,
  resolution_photo_ids text[] NOT NULL DEFAULT '{}',
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (citizen_id, client_request_id)
);
CREATE INDEX IF NOT EXISTS request_status ON request(status);
CREATE INDEX IF NOT EXISTS request_team ON request(team_id, queue_order);
CREATE TABLE IF NOT EXISTS request_event (
  id uuid PRIMARY KEY,
  request_id uuid NOT NULL REFERENCES request(id) ON DELETE CASCADE,
  status text NOT NULL,
  type text NOT NULL,
  body text NOT NULL,
  public boolean NOT NULL,
  actor_role text NOT NULL,
  actor_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS request_event_request ON request_event(request_id, created_at);
CREATE TABLE IF NOT EXISTS photo (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL,
  client_id text NOT NULL,
  request_id uuid,
  path text NOT NULL,
  content_type text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_id, client_id)
);
CREATE TABLE IF NOT EXISTS setting (
  key text PRIMARY KEY,
  value jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS push_token (
  token text PRIMARY KEY,
  user_id text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);
`,
  },
  {
    name: "002_faz2",
    sql: `
-- Faz 2: only additions, so Faz 1 code keeps working on this schema.
ALTER TABLE request ADD COLUMN IF NOT EXISTS merged_into uuid REFERENCES request(id);
CREATE INDEX IF NOT EXISTS request_merged_into ON request(merged_into);
CREATE INDEX IF NOT EXISTS request_category_status ON request(category, status);

CREATE TABLE IF NOT EXISTS request_supporter (
  request_id uuid NOT NULL REFERENCES request(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (request_id, user_id)
);
CREATE INDEX IF NOT EXISTS request_supporter_user ON request_supporter(user_id);

CREATE TABLE IF NOT EXISTS announcement (
  id uuid PRIMARY KEY,
  institution_id text,
  title text NOT NULL,
  body text NOT NULL,
  neighborhood text,
  request_id uuid REFERENCES request(id) ON DELETE SET NULL,
  starts_at timestamptz NOT NULL DEFAULT now(),
  ends_at timestamptz NOT NULL,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS announcement_active ON announcement(ends_at);

CREATE TABLE IF NOT EXISTS crew_application (
  id uuid PRIMARY KEY,
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  institution_id text NOT NULL,
  team_id text NOT NULL REFERENCES team(id),
  phone text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  decision_note text,
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS crew_application_pending ON crew_application(user_id) WHERE status = 'pending';
`,
  },
  {
    name: "003_photo_checks",
    sql: `
-- Advisory AI checks: does the citizen's photo fit the report, does the crew's closing photo confirm the fix.
ALTER TABLE request ADD COLUMN IF NOT EXISTS photo_check jsonb;
ALTER TABLE request ADD COLUMN IF NOT EXISTS resolution_check jsonb;
`,
  },
  {
    name: "004_referral",
    sql: `
-- Requests outside Oltu: the place found from the point and the numbers offered to the citizen.
ALTER TABLE request ADD COLUMN IF NOT EXISTS referral jsonb;
`,
  },
  {
    name: "005_feedback_duplicates",
    sql: `
-- The citizen's confirmation and 1-5 rating after a request is resolved.
ALTER TABLE request ADD COLUMN IF NOT EXISTS feedback jsonb;
-- A possible earlier report of the same problem, suggested to staff for merging.
ALTER TABLE request ADD COLUMN IF NOT EXISTS duplicate_hint jsonb;
ALTER TABLE request ADD COLUMN IF NOT EXISTS duplicate_dismissed boolean NOT NULL DEFAULT false;
`,
  },
  {
    name: "006_citizen_places_outages",
    sql: `
-- The arrival time first promised to the citizen for the current assignment, to explain a slip honestly.
ALTER TABLE request ADD COLUMN IF NOT EXISTS eta_promised timestamptz;
-- What an announcement is about (a category, e.g. water for a planned outage) and where it applies.
ALTER TABLE announcement ADD COLUMN IF NOT EXISTS category text;
ALTER TABLE announcement ADD COLUMN IF NOT EXISTS lat double precision;
ALTER TABLE announcement ADD COLUMN IF NOT EXISTS lng double precision;
ALTER TABLE announcement ADD COLUMN IF NOT EXISTS radius_m integer;
-- A citizen's saved places (home, work): their neighborhood's notices come first.
CREATE TABLE IF NOT EXISTS citizen_place (
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  label text NOT NULL CHECK (label IN ('home','work')),
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  neighborhood text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, label)
);
`,
  },
  {
    name: "007_crew_hold",
    sql: `
-- The crew paused the job: why (material, weather, access) and when they expect to continue.
ALTER TABLE request ADD COLUMN IF NOT EXISTS hold jsonb;
`,
  },
  {
    name: "008_event_claimed_at",
    sql: `
-- When the crew says they pressed the button (an action queued offline). Informational only: the
-- event's own time is the server's, so delays, ETAs and reports cannot be backdated.
ALTER TABLE request_event ADD COLUMN IF NOT EXISTS claimed_at timestamptz;
`,
  },
  {
    name: "009_incidents_shifts",
    sql: `
-- A major outage an institution already knows about: one main request, an area, an expected end.
-- New reports of the same kind inside the area join it instead of becoming separate jobs.
CREATE TABLE IF NOT EXISTS incident (
  id uuid PRIMARY KEY,
  institution_id text NOT NULL,
  category text NOT NULL,
  title text NOT NULL,
  note text NOT NULL DEFAULT '',
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  radius_m integer NOT NULL,
  expected_end timestamptz NOT NULL,
  request_id uuid NOT NULL REFERENCES request(id),
  announcement_id uuid,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);
CREATE INDEX IF NOT EXISTS incident_open ON incident(status, category);
-- A team's weekly plan: on which weekdays (0 = Sunday) from when to when, local time.
CREATE TABLE IF NOT EXISTS team_shift (
  team_id text NOT NULL REFERENCES team(id),
  weekday smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  starts text NOT NULL,
  ends text NOT NULL,
  PRIMARY KEY (team_id, weekday)
);
`,
  },
  {
    name: "010_phone_intake",
    sql: `
-- How a request came in when not from the app (a call to the center): caller's name and phone, staff only.
ALTER TABLE request ADD COLUMN IF NOT EXISTS intake jsonb;
`,
  },
  {
    name: "011_messages_maintenance_survey",
    sql: `
-- An institution sent the request back as not theirs: the agent leaves it for the center to route.
ALTER TABLE request ADD COLUMN IF NOT EXISTS sent_back_by text;
-- Short messages between staff or crew and the reporting citizen, inside one request.
CREATE TABLE IF NOT EXISTS request_message (
  id uuid PRIMARY KEY,
  request_id uuid NOT NULL REFERENCES request(id) ON DELETE CASCADE,
  author_role text NOT NULL CHECK (author_role IN ('citizen','center','institution','crew')),
  author_id text NOT NULL,
  body text NOT NULL,
  photo_ids uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS request_message_request ON request_message(request_id, created_at);
-- Planned (preventive) maintenance opened by the center where problems keep coming back.
CREATE TABLE IF NOT EXISTS maintenance (
  id uuid PRIMARY KEY,
  institution_id text NOT NULL,
  category text NOT NULL,
  title text NOT NULL,
  note text NOT NULL DEFAULT '',
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  radius_m integer NOT NULL,
  due_date date NOT NULL,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','done','cancelled')),
  done_note text,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  done_at timestamptz
);
-- One satisfaction answer per citizen per month.
CREATE TABLE IF NOT EXISTS survey_answer (
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  month text NOT NULL,
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment text NOT NULL DEFAULT '',
  neighborhood text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, month)
);
-- Which monthly reports went out, so the scheduled job never sends one twice.
CREATE TABLE IF NOT EXISTS monthly_report (
  month text PRIMARY KEY,
  sent_at timestamptz NOT NULL,
  recipients integer NOT NULL
);
`,
  },
  {
    name: "012_panel_applications",
    sql: `
-- Someone asks for a web panel account (center or institution staff) from the sign-in page.
-- The account exists at once but opens nothing until the center approves the request.
CREATE TABLE IF NOT EXISTS panel_application (
  id uuid PRIMARY KEY,
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('center','institution')),
  institution_id text,
  phone text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  decision_note text,
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS panel_application_pending ON panel_application(user_id) WHERE status = 'pending';
`,
  },
];
