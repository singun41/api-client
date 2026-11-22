ALTER TABLE environment_variables RENAME TO previous_variables;
CREATE TABLE environment_variables (
    environment_id INTEGER NOT NULL REFERENCES environments (id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    plain_value TEXT,
    secret_id TEXT UNIQUE,
    PRIMARY KEY (environment_id, name),
    CHECK (plain_value IS NULL OR secret_id IS NULL)
);
INSERT INTO environment_variables SELECT environment_id, name, plain_value, secret_id FROM previous_variables;
DROP TABLE previous_variables;
PRAGMA user_version = 3;
