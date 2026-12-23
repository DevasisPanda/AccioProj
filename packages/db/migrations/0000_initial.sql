CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (email = lower(btrim(email)) AND length(email) > 0),
  password_hash text NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  role text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
--> statement-breakpoint
CREATE TABLE matches (
  id text PRIMARY KEY,
  title text NOT NULL,
  team_a text NOT NULL,
  team_b text NOT NULL CHECK (team_a <> team_b),
  status text NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'innings_break', 'completed')),
  current_innings integer NOT NULL DEFAULT 1 CHECK (current_innings IN (1, 2)),
  overs_limit integer NOT NULL DEFAULT 20 CHECK (overs_limit > 0),
  match_cycle integer NOT NULL DEFAULT 1 CHECK (match_cycle > 0),
  last_seq bigint NOT NULL DEFAULT 0 CHECK (last_seq BETWEEN 0 AND 9007199254740991),
  next_delivery_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  score_state jsonb,
  next_prediction jsonb,
  roster_version integer NOT NULL DEFAULT 1 CHECK (roster_version > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
--> statement-breakpoint
CREATE TABLE rosters (
  match_id text NOT NULL REFERENCES matches(id),
  version integer NOT NULL CHECK (version > 0),
  team text NOT NULL,
  position integer NOT NULL CHECK (position BETWEEN 1 AND 11),
  player_name text NOT NULL CHECK (length(btrim(player_name)) > 0),
  can_bowl boolean NOT NULL DEFAULT false,
  PRIMARY KEY (match_id, version, team, position),
  UNIQUE (match_id, version, team, player_name)
);
--> statement-breakpoint
CREATE TABLE balls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id text NOT NULL REFERENCES matches(id),
  seq bigint NOT NULL CHECK (seq BETWEEN 1 AND 9007199254740991),
  match_cycle integer NOT NULL CHECK (match_cycle > 0),
  innings integer NOT NULL CHECK (innings IN (1, 2)),
  over_number integer NOT NULL CHECK (over_number > 0),
  ball_in_over integer NOT NULL,
  is_legal boolean NOT NULL,
  striker_name text NOT NULL,
  non_striker_name text NOT NULL CHECK (striker_name <> non_striker_name),
  bowler_name text NOT NULL,
  roster_version integer NOT NULL DEFAULT 1 CHECK (roster_version > 0),
  runs_off_bat integer NOT NULL CHECK (runs_off_bat >= 0),
  extras_runs integer NOT NULL CHECK (extras_runs >= 0),
  extras_type text NOT NULL CHECK (extras_type IN ('none', 'wide', 'no_ball', 'bye', 'leg_bye')),
  total_runs integer NOT NULL CHECK (total_runs = runs_off_bat + extras_runs),
  is_wicket boolean NOT NULL,
  wicket_type text,
  dismissed_batter text,
  score_after jsonb NOT NULL,
  slot_after jsonb,
  commentary text,
  commentary_source text CHECK (commentary_source IN ('model', 'fallback')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  server_timestamp bigint NOT NULL DEFAULT (extract(epoch FROM clock_timestamp()) * 1000)::bigint,
  CONSTRAINT balls_match_seq_key UNIQUE (match_id, seq),
  CONSTRAINT balls_slot_check CHECK ((is_legal AND ball_in_over BETWEEN 1 AND 6) OR (NOT is_legal AND ball_in_over BETWEEN 0 AND 5)),
  CONSTRAINT balls_legal_check CHECK (is_legal = (extras_type NOT IN ('wide', 'no_ball'))),
  CONSTRAINT balls_extras_check CHECK (
    (extras_type = 'none' AND extras_runs = 0) OR (extras_type = 'no_ball' AND extras_runs = 1) OR
    (extras_type IN ('wide', 'bye', 'leg_bye') AND extras_runs > 0 AND runs_off_bat = 0)
  ),
  CONSTRAINT balls_dismissal_check CHECK (
    (is_wicket AND wicket_type IS NOT NULL AND dismissed_batter IS NOT NULL AND dismissed_batter IN (striker_name, non_striker_name))
    OR (NOT is_wicket AND wicket_type IS NULL AND dismissed_batter IS NULL)
  ),
  CONSTRAINT balls_timestamp_check CHECK (server_timestamp BETWEEN 0 AND 9007199254740991)
);
--> statement-breakpoint
CREATE INDEX balls_over_idx ON balls (match_id, match_cycle, innings, over_number, seq);
--> statement-breakpoint
CREATE TABLE predictions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id text NOT NULL REFERENCES matches(id),
  match_cycle integer NOT NULL CHECK (match_cycle > 0),
  user_id uuid NOT NULL REFERENCES users(id),
  innings integer NOT NULL CHECK (innings IN (1, 2)),
  over_number integer NOT NULL CHECK (over_number > 0),
  bucket text NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'scored', 'void')),
  points_awarded integer,
  scored_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT predictions_slot_key UNIQUE (match_id, match_cycle, user_id, innings, over_number),
  CONSTRAINT predictions_score_check CHECK (
    (status IN ('pending', 'void') AND points_awarded IS NULL AND scored_at IS NULL)
    OR (status = 'scored' AND points_awarded IS NOT NULL AND points_awarded IN (0, 3, 10) AND scored_at IS NOT NULL)
  )
);
--> statement-breakpoint
CREATE INDEX predictions_settle_idx ON predictions (match_id, match_cycle, innings, over_number, status);
--> statement-breakpoint
CREATE INDEX predictions_history_idx ON predictions (match_id, user_id, match_cycle);
--> statement-breakpoint
CREATE TABLE chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id text NOT NULL REFERENCES matches(id),
  user_id uuid NOT NULL REFERENCES users(id),
  user_name text NOT NULL,
  text text NOT NULL CHECK (length(btrim(text)) BETWEEN 1 AND 300),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
--> statement-breakpoint
CREATE INDEX chat_history_idx ON chat_messages (match_id, created_at DESC, id DESC);
--> statement-breakpoint
CREATE TABLE innings_summaries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id text NOT NULL REFERENCES matches(id),
  match_cycle integer NOT NULL CHECK (match_cycle > 0),
  innings integer NOT NULL CHECK (innings IN (1, 2)),
  through_seq bigint NOT NULL,
  summary_text text NOT NULL CHECK (length(btrim(summary_text)) > 0),
  highlights_json jsonb NOT NULL CHECK (
    jsonb_typeof(highlights_json) = 'array' AND jsonb_array_length(highlights_json) = 3
    AND jsonb_typeof(highlights_json->0) = 'string' AND length(btrim(highlights_json->>0)) > 0
    AND jsonb_typeof(highlights_json->1) = 'string' AND length(btrim(highlights_json->>1)) > 0
    AND jsonb_typeof(highlights_json->2) = 'string' AND length(btrim(highlights_json->>2)) > 0
  ),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (match_id, match_cycle, innings),
  FOREIGN KEY (match_id, through_seq) REFERENCES balls(match_id, seq)
);
--> statement-breakpoint
CREATE TABLE outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_key text NOT NULL UNIQUE,
  match_id text NOT NULL REFERENCES matches(id),
  kind text NOT NULL,
  related_seq bigint,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_until timestamptz,
  lease_owner text,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  dispatched_at timestamptz,
  FOREIGN KEY (match_id, related_seq) REFERENCES balls(match_id, seq)
);
--> statement-breakpoint
CREATE INDEX outbox_pending_idx ON outbox (available_at, created_at, id) WHERE dispatched_at IS NULL;
--> statement-breakpoint
CREATE TABLE jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_key text NOT NULL UNIQUE,
  kind text NOT NULL,
  match_id text NOT NULL REFERENCES matches(id),
  match_cycle integer NOT NULL CHECK (match_cycle > 0),
  innings integer CHECK (innings IN (1, 2)),
  through_seq bigint,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'running', 'completed', 'failed')),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_owner text,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error_code text,
  completed_at timestamptz,
  FOREIGN KEY (match_id, through_seq) REFERENCES balls(match_id, seq)
);
--> statement-breakpoint
CREATE INDEX jobs_claim_idx ON jobs (state, available_at, lease_until);
--> statement-breakpoint
CREATE TABLE push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  match_id text NOT NULL REFERENCES matches(id),
  endpoint text NOT NULL,
  p256dh text NOT NULL,
  auth text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz,
  UNIQUE (match_id, endpoint)
);
--> statement-breakpoint
CREATE INDEX push_active_idx ON push_subscriptions (match_id) WHERE revoked_at IS NULL;
--> statement-breakpoint
CREATE TABLE push_deliveries (
  subscription_id uuid NOT NULL REFERENCES push_subscriptions(id),
  match_id text NOT NULL REFERENCES matches(id),
  seq bigint NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'running', 'completed', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (subscription_id, match_id, seq),
  FOREIGN KEY (match_id, seq) REFERENCES balls(match_id, seq)
);
