CREATE TABLE IF NOT EXISTS agendas (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  logo_url TEXT,
  ical_url TEXT,
  last_synced_at TEXT,
  last_sync_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  agenda_id TEXT REFERENCES agendas(id) ON DELETE CASCADE,
  username TEXT NOT NULL UNIQUE,
  password TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('master', 'admin', 'user')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  agenda_id TEXT NOT NULL REFERENCES agendas(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  city TEXT NOT NULL,
  state TEXT NOT NULL,
  venue TEXT,
  type TEXT NOT NULL DEFAULT 'CONFIRMADO',
  time TEXT,
  soundcheck TEXT,
  lat REAL,
  lng REAL,
  notes TEXT,
  external_uid TEXT,
  source TEXT NOT NULL DEFAULT 'manual' CHECK(source IN ('manual', 'ical')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(agenda_id, external_uid)
);

CREATE INDEX IF NOT EXISTS idx_events_agenda_date ON events(agenda_id, date, time);
CREATE INDEX IF NOT EXISTS idx_events_ical ON events(agenda_id, source, external_uid);
