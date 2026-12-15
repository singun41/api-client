use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use uuid::Uuid;

use crate::{
    credentials::{CredentialStore, SystemCredentialStore},
    workspace::{StoreResult, connect, db_path, storage_error},
};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Settings {
    pub(crate) environments: Vec<Environment>,
    pub(crate) active_environment_id: Option<i64>,
    theme: String,
    cleanup_pending: bool,
}

#[derive(Serialize)]
pub(crate) struct Environment {
    id: i64,
    name: String,
    variables: Vec<PublicVariable>,
}

#[derive(Serialize)]
pub(crate) struct PublicVariable {
    unset: bool,
    name: String,
    value: Option<String>,
    secret: bool,
}

pub(crate) struct Variable {
    pub(crate) value: Option<String>,
    pub(crate) secret_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Theme {
    Light,
    Dark,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum SettingsChange {
    SetTheme {
        theme: Theme,
    },
    SetActive {
        id: Option<i64>,
    },
    CreateEnvironment {
        name: String,
    },
    RenameEnvironment {
        id: i64,
        name: String,
    },
    DeleteEnvironment {
        id: i64,
    },
    SaveVariable {
        env_id: i64,
        original_name: Option<String>,
        name: String,
        secret: bool,
        value: Option<String>,
    },
    DeleteVariable {
        env_id: i64,
        name: String,
    },
}

pub(crate) fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte))
}

pub(crate) fn variable(db: &Connection, env_id: i64, name: &str) -> StoreResult<Option<Variable>> {
    db.query_row(
        "SELECT plain_value, secret_id FROM environment_variables WHERE environment_id = ?1 AND name = ?2",
        params![env_id, name],
        |row| Ok(Variable { value: row.get(0)?, secret_id: row.get(1)? }),
    ).optional().map_err(storage_error)
}

pub(crate) fn environment_exists(db: &Connection, id: i64) -> StoreResult<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM environments WHERE id = ?1)",
        [id],
        |row| row.get(0),
    )
    .map_err(storage_error)
}

fn check_environment(db: &Connection, id: i64) -> StoreResult<()> {
    if environment_exists(db, id)? {
        Ok(())
    } else {
        Err("환경을 찾을 수 없습니다.".into())
    }
}

fn environment_name(name: &str) -> StoreResult<&str> {
    let name = name.trim();
    if name.is_empty() {
        Err("환경 이름을 입력하세요.".into())
    } else {
        Ok(name)
    }
}

pub(crate) fn state(db: &Connection) -> StoreResult<Settings> {
    let (active_environment_id, theme) = db
        .query_row(
            "SELECT active_environment_id, theme FROM app_settings WHERE singleton = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(storage_error)?;
    let mut envs = db
        .prepare("SELECT id, name FROM environments ORDER BY id")
        .map_err(storage_error)?;
    let mut vars = db
        .prepare(
            "SELECT name, plain_value, plain_value IS NULL, plain_value IS NULL AND secret_id IS NULL FROM environment_variables
         WHERE environment_id = ?1 ORDER BY name",
        )
        .map_err(storage_error)?;
    let mut environments = Vec::new();
    let mut rows = envs.query([]).map_err(storage_error)?;
    while let Some(row) = rows.next().map_err(storage_error)? {
        let id: i64 = row.get(0).map_err(storage_error)?;
        let variables = vars
            .query_map([id], |row| {
                Ok(PublicVariable {
                    name: row.get(0)?,
                    value: row.get(1)?,
                    secret: row.get(2)?,
                    unset: row.get(3)?,
                })
            })
            .map_err(storage_error)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(storage_error)?;
        environments.push(Environment {
            id,
            name: row.get(1).map_err(storage_error)?,
            variables,
        });
    }
    let cleanup_pending = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM credential_cleanup)",
            [],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    Ok(Settings {
        environments,
        active_environment_id,
        theme,
        cleanup_pending,
    })
}

pub(crate) fn queue_cleanup(db: &Connection, id: &str) -> StoreResult<()> {
    db.execute(
        "INSERT OR IGNORE INTO credential_cleanup (secret_id) VALUES (?1)",
        [id],
    )
    .map_err(storage_error)?;
    Ok(())
}

fn clean_credentials(db: &Connection, credentials: &impl CredentialStore) {
    let ids = (|| -> rusqlite::Result<Vec<String>> {
        let mut stmt = db.prepare("SELECT secret_id FROM credential_cleanup")?;
        stmt.query_map([], |row| row.get(0))?.collect()
    })();
    if let Ok(ids) = ids {
        for id in ids {
            if credentials.remove(&id).is_ok() {
                let _ = db.execute("DELETE FROM credential_cleanup WHERE secret_id = ?1", [&id]);
            }
        }
    }
}

fn update(
    db: &mut Connection,
    credentials: &impl CredentialStore,
    change: SettingsChange,
) -> StoreResult<Settings> {
    let mut created_key = None;
    let outcome = (|| -> StoreResult<Settings> {
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        match change {
            SettingsChange::SetTheme { theme } => {
                let theme = match theme {
                    Theme::Light => "light",
                    Theme::Dark => "dark",
                };
                tx.execute(
                    "UPDATE app_settings SET theme = ?1 WHERE singleton = 1",
                    [theme],
                )
                .map_err(storage_error)?;
            }
            SettingsChange::SetActive { id } => {
                if let Some(id) = id {
                    check_environment(&tx, id)?;
                }
                tx.execute(
                    "UPDATE app_settings SET active_environment_id = ?1 WHERE singleton = 1",
                    [id],
                )
                .map_err(storage_error)?;
            }
            SettingsChange::CreateEnvironment { name } => {
                tx.execute(
                    "INSERT INTO environments (name) VALUES (?1)",
                    [environment_name(&name)?],
                )
                .map_err(storage_error)?;
            }
            SettingsChange::RenameEnvironment { id, name } => {
                check_environment(&tx, id)?;
                tx.execute(
                    "UPDATE environments SET name = ?1 WHERE id = ?2",
                    params![environment_name(&name)?, id],
                )
                .map_err(storage_error)?;
            }
            SettingsChange::DeleteEnvironment { id } => {
                check_environment(&tx, id)?;
                tx.execute(
                    "INSERT OR IGNORE INTO credential_cleanup SELECT secret_id FROM environment_variables
                     WHERE environment_id = ?1 AND secret_id IS NOT NULL", [id],
                ).map_err(storage_error)?;
                tx.execute("DELETE FROM environments WHERE id = ?1", [id])
                    .map_err(storage_error)?;
            }
            SettingsChange::SaveVariable {
                env_id,
                original_name,
                name,
                secret,
                value,
            } => {
                check_environment(&tx, env_id)?;
                if !valid_name(&name) {
                    return Err(
                        "변수 이름에 영문, 숫자, 밑줄, 마침표, 하이픈을 사용할 수 있습니다.".into(),
                    );
                }
                let previous = original_name
                    .as_deref()
                    .map(|original| {
                        variable(&tx, env_id, original)?
                            .ok_or_else(|| "편집할 변수를 찾을 수 없습니다.".to_owned())
                    })
                    .transpose()?;
                if original_name.as_deref() != Some(&name)
                    && variable(&tx, env_id, &name)?.is_some()
                {
                    return Err("이 환경에 같은 이름의 변수가 있습니다.".into());
                }
                let old_key = previous.as_ref().and_then(|item| item.secret_id.as_deref());
                let (plain, key) = if secret {
                    match (value, old_key) {
                        (None, Some(id)) => (None, Some(id.to_owned())),
                        (Some(value), _) => {
                            let id = Uuid::new_v4().to_string();
                            created_key = Some(id.clone());
                            credentials.write(&id, &value)?;
                            (None, Some(id))
                        }
                        (None, None) => return Err("저장할 비밀값을 입력하세요.".into()),
                    }
                } else {
                    (Some(value.unwrap_or_default()), None)
                };
                if let Some(original) = original_name {
                    tx.execute(
                        "DELETE FROM environment_variables WHERE environment_id = ?1 AND name = ?2",
                        params![env_id, original],
                    )
                    .map_err(storage_error)?;
                }
                tx.execute(
                    "INSERT INTO environment_variables (environment_id, name, plain_value, secret_id)
                     VALUES (?1, ?2, ?3, ?4)", params![env_id, name, plain, key],
                ).map_err(storage_error)?;
                if let Some(old) = old_key.filter(|old| Some(*old) != key.as_deref()) {
                    queue_cleanup(&tx, old)?;
                }
            }
            SettingsChange::DeleteVariable { env_id, name } => {
                let entry =
                    variable(&tx, env_id, &name)?.ok_or("삭제할 변수를 찾을 수 없습니다.")?;
                if let Some(id) = entry.secret_id {
                    queue_cleanup(&tx, &id)?;
                }
                tx.execute(
                    "DELETE FROM environment_variables WHERE environment_id = ?1 AND name = ?2",
                    params![env_id, name],
                )
                .map_err(storage_error)?;
            }
        }
        let snapshot = state(&tx)?;
        tx.commit().map_err(storage_error)?;
        Ok(snapshot)
    })();
    if outcome.is_err()
        && let Some(id) = created_key
        && credentials.remove(&id).is_err()
    {
        let _ = queue_cleanup(db, &id);
    }
    clean_credentials(db, credentials);
    let mut snapshot = outcome?;
    snapshot.cleanup_pending =
        state(db).map_or(snapshot.cleanup_pending, |current| current.cleanup_pending);
    Ok(snapshot)
}

#[tauri::command]
pub(crate) async fn load_settings(app: AppHandle) -> StoreResult<Settings> {
    tauri::async_runtime::spawn_blocking(move || {
        let db = connect(&db_path(&app)?)?;
        let credentials = SystemCredentialStore::new(&app.config().identifier);
        clean_credentials(&db, &credentials);
        state(&db)
    })
    .await
    .map_err(storage_error)?
}

#[tauri::command]
pub(crate) async fn change_settings(
    app: AppHandle,
    change: SettingsChange,
) -> StoreResult<Settings> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut db = connect(&db_path(&app)?)?;
        let credentials = SystemCredentialStore::new(&app.config().identifier);
        update(&mut db, &credentials, change)
    })
    .await
    .map_err(storage_error)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::credentials::tests::Vault;

    fn secret(old: Option<&str>, value: &str) -> SettingsChange {
        SettingsChange::SaveVariable {
            env_id: 1,
            original_name: old.map(str::to_owned),
            name: "key".into(),
            secret: true,
            value: Some(value.into()),
        }
    }

    #[test]
    fn secret_rotation_rollback_and_cleanup_preserve_active_references() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("workspace.sqlite3");
        let mut db = connect(&path).unwrap();
        let vault = Vault::default();
        update(
            &mut db,
            &vault,
            SettingsChange::CreateEnvironment {
                name: "Local".into(),
            },
        )
        .unwrap();
        update(&mut db, &vault, SettingsChange::SetActive { id: Some(1) }).unwrap();
        let original = "api-client-m3-old-marker";
        let replacement = "api-client-m3-new-marker";
        let loaded = update(&mut db, &vault, secret(None, original)).unwrap();
        assert!(!serde_json::to_string(&loaded).unwrap().contains(original));
        let first_key = variable(&db, 1, "key").unwrap().unwrap().secret_id.unwrap();
        db.execute_batch(
            "CREATE TEMP TRIGGER reject_write BEFORE INSERT ON environment_variables
             BEGIN SELECT RAISE(ABORT, 'test failure'); END;",
        )
        .unwrap();
        assert!(update(&mut db, &vault, secret(Some("key"), replacement)).is_err());
        assert_eq!(vault.values.borrow().len(), 1);
        assert_eq!(vault.values.borrow()[&first_key], original);
        assert_eq!(
            variable(&db, 1, "key").unwrap().unwrap().secret_id,
            Some(first_key.clone())
        );
        db.execute_batch("DROP TRIGGER reject_write;").unwrap();
        vault.fail_delete.set(true);
        let next = update(&mut db, &vault, secret(Some("key"), replacement)).unwrap();
        assert!(next.cleanup_pending);
        let current_key = variable(&db, 1, "key").unwrap().unwrap().secret_id.unwrap();
        assert_ne!(current_key, first_key);
        assert_eq!(vault.values.borrow()[&current_key], replacement);
        vault.fail_delete.set(false);
        clean_credentials(&db, &vault);
        assert!(!state(&db).unwrap().cleanup_pending);
        assert!(!vault.values.borrow().contains_key(&first_key));

        update(
            &mut db,
            &vault,
            SettingsChange::SetTheme { theme: Theme::Dark },
        )
        .unwrap();
        drop(db);
        let mut db = connect(&path).unwrap();
        let loaded = state(&db).unwrap();
        assert_eq!(loaded.theme, "dark");
        assert_eq!(loaded.active_environment_id, Some(1));
        let bytes = std::fs::read(&path).unwrap();
        for value in [original, replacement] {
            assert!(
                !bytes
                    .windows(value.len())
                    .any(|window| window == value.as_bytes())
            );
        }
        let next = update(&mut db, &vault, SettingsChange::DeleteEnvironment { id: 1 }).unwrap();
        assert_eq!(next.active_environment_id, None);
        assert!(vault.values.borrow().is_empty());
    }
}
