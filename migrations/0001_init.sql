CREATE TABLE campaigns (
  id TEXT PRIMARY KEY,
  key_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  rescuer TEXT NOT NULL,
  daily INTEGER NOT NULL,
  medical INTEGER NOT NULL,
  pet TEXT NOT NULL,
  proba TEXT NOT NULL,
  photo BLOB NOT NULL,
  created_at INTEGER NOT NULL,
  skipped INTEGER NOT NULL DEFAULT 0,
  adopted_at INTEGER,
  moved INTEGER
);
CREATE INDEX campaigns_created ON campaigns (created_at);
-- Append-only ledger. It holds no personal details, so rows stay when a campaign is deleted.
CREATE TABLE entries (
  id TEXT PRIMARY KEY,
  campaign TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('gift', 'pool', 'release')),
  amount INTEGER NOT NULL CHECK (amount >= 0),
  at INTEGER NOT NULL
);
CREATE INDEX entries_campaign ON entries (campaign);
CREATE TABLE pool (id INTEGER PRIMARY KEY CHECK (id = 1), amount INTEGER NOT NULL CHECK (amount >= 0));
INSERT INTO pool VALUES (1, 0);
CREATE TABLE hits (who TEXT NOT NULL, what TEXT NOT NULL, hour INTEGER NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (who, what, hour));
CREATE TABLE settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO settings VALUES ('salt', lower(hex(randomblob(16))));
