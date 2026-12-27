-- Trial MCP only. History IDs are unique across all users. The application
-- locks the authenticated owner's history row before accessing any daily data.
CREATE TABLE IF NOT EXISTS trial_reports (
  owner_id text NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 200),
  history_id uuid NOT NULL REFERENCES public_plan_history (id) ON DELETE CASCADE,
  day date NOT NULL,
  version uuid NOT NULL,
  baseline text NOT NULL,
  report jsonb NOT NULL CHECK (jsonb_typeof(report) = 'object' AND octet_length(report::text) <= 1048576),
  confirmed boolean NOT NULL,
  ticket uuid UNIQUE,
  expires_ms bigint,
  seen smallint NOT NULL DEFAULT 0 CHECK (seen BETWEEN 0 AND 63),
  PRIMARY KEY (owner_id,history_id,day),
  CHECK ((ticket IS NULL) = (expires_ms IS NULL))
);
CREATE INDEX IF NOT EXISTS trial_history_idx ON trial_reports (history_id);

CREATE TABLE IF NOT EXISTS trial_photos (
  owner_id text NOT NULL,
  history_id uuid NOT NULL,
  day date NOT NULL,
  photo_id uuid PRIMARY KEY,
  slot smallint NOT NULL CHECK (slot BETWEEN 1 AND 6),
  item text NOT NULL CHECK (length(item) BETWEEN 1 AND 500),
  location text NOT NULL CHECK (length(location) BETWEEN 1 AND 120),
  image bytea NOT NULL CHECK (octet_length(image) BETWEEN 60 AND 337920),
  thumbnail bytea NOT NULL CHECK (octet_length(thumbnail) BETWEEN 60 AND 12288),
  signature text NOT NULL,
  UNIQUE (owner_id,history_id,signature),
  UNIQUE (owner_id,history_id,day,slot),
  FOREIGN KEY (owner_id,history_id,day)
    REFERENCES trial_reports(owner_id,history_id,day) ON DELETE CASCADE
);
