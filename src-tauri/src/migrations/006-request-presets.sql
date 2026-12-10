CREATE TABLE request_presets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id INTEGER NOT NULL REFERENCES workspace_items (id) ON DELETE CASCADE,
    name TEXT NOT NULL CHECK (length(trim(name)) > 0),
    content TEXT NOT NULL,
    UNIQUE (request_id, name)
);

PRAGMA user_version = 6;
