CREATE TABLE environments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL CHECK (length(trim(name)) > 0)
);

CREATE TABLE environment_variables (
    environment_id INTEGER NOT NULL REFERENCES environments (id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    plain_value TEXT,
    secret_id TEXT UNIQUE,
    PRIMARY KEY (environment_id, name),
    CHECK ((plain_value IS NULL) <> (secret_id IS NULL))
);

CREATE TABLE app_settings (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    active_environment_id INTEGER REFERENCES environments (id) ON DELETE SET NULL,
    theme TEXT NOT NULL CHECK (theme IN ('light', 'dark'))
);

INSERT INTO app_settings (singleton, theme) VALUES (1, 'light');

CREATE TABLE credential_cleanup (secret_id TEXT PRIMARY KEY);

CREATE TABLE execution_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id INTEGER REFERENCES workspace_items (id) ON DELETE SET NULL,
    started_at_ms INTEGER NOT NULL,
    method TEXT NOT NULL,
    host TEXT,
    status INTEGER,
    error_kind TEXT,
    elapsed_ms INTEGER NOT NULL,
    CHECK ((status IS NULL) <> (error_kind IS NULL))
);

PRAGMA user_version = 2;
