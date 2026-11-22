CREATE TABLE workspace_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    parent_id INTEGER REFERENCES workspace_items (id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('collection', 'folder', 'request')),
    name TEXT NOT NULL CHECK (length(trim(name)) > 0),
    position INTEGER NOT NULL CHECK (position >= 0),
    revision INTEGER NOT NULL DEFAULT 1,
    definition TEXT,
    CHECK ((kind = 'collection') = (parent_id IS NULL)),
    CHECK ((kind = 'request') = (definition IS NOT NULL))
);

CREATE INDEX workspace_sibling_order ON workspace_items (parent_id, position, id);

PRAGMA user_version = 1;
