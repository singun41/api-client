ALTER TABLE workspace_items ADD COLUMN environment_id INTEGER
    REFERENCES environments (id) ON DELETE SET NULL;

PRAGMA user_version = 5;
