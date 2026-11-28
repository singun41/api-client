CREATE TABLE mcp_settings (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    port INTEGER NOT NULL DEFAULT 47823 CHECK (port BETWEEN 1024 AND 65535),
    token_hash BLOB CHECK (token_hash IS NULL OR length(token_hash) = 32),
    allow_save INTEGER NOT NULL DEFAULT 0 CHECK (allow_save IN (0, 1))
);

INSERT INTO mcp_settings (singleton) VALUES (1);

CREATE TABLE mcp_allowed_hosts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pattern TEXT NOT NULL UNIQUE,
    methods TEXT NOT NULL CHECK (length(methods) > 0)
);

PRAGMA user_version = 4;
