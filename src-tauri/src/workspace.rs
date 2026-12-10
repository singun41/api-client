#[path = "exchange.rs"]
pub(crate) mod exchange;
use std::{
    path::{Path, PathBuf},
    time::Duration,
};

use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::{assertions::Assertion, http_contract::RequestDraft};

pub(crate) type StoreResult<T> = Result<T, String>;

#[derive(Deserialize, Serialize)]
pub(crate) struct Definition {
    pub(crate) request: RequestDraft,
    #[serde(default)]
    pub(crate) tests: Vec<Assertion>,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ItemKind {
    Collection,
    Folder,
    Request,
}

impl ItemKind {
    fn name(self) -> &'static str {
        match self {
            Self::Collection => "collection",
            Self::Folder => "folder",
            Self::Request => "request",
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Item {
    pub(crate) id: i64,
    pub(crate) parent_id: Option<i64>,
    pub(crate) kind: ItemKind,
    pub(crate) name: String,
    pub(crate) revision: i64,
    pub(crate) definition: Option<Definition>,
    /// 컬렉션 바로 아래 폴더에 지정한 환경입니다. 이 폴더나 하위 항목을 선택하면 활성 환경이 됩니다.
    pub(crate) environment_id: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Direction {
    Up,
    Down,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Mutation {
    CreateCollection {
        name: String,
    },
    CreateFolder {
        parent_id: i64,
        name: String,
    },
    Rename {
        id: i64,
        name: String,
    },
    SaveNew {
        parent_id: i64,
        name: String,
        definition: Definition,
    },
    UpdateRequest {
        id: i64,
        revision: i64,
        name: String,
        definition: Definition,
    },
    Duplicate {
        id: i64,
    },
    Move {
        id: i64,
        parent_id: i64,
    },
    Reorder {
        id: i64,
        direction: Direction,
    },
    Delete {
        id: i64,
        descendants: Vec<i64>,
    },
    SetEnvironment {
        id: i64,
        environment_id: Option<i64>,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MutationResult {
    pub(crate) items: Vec<Item>,
    pub(crate) affected_id: Option<i64>,
}

pub(crate) fn storage_error(_: impl std::error::Error) -> String {
    "로컬 저장소 작업에 실패했습니다. 잠시 후 다시 시도하세요.".into()
}

pub(crate) fn connect(path: &Path) -> StoreResult<Connection> {
    let mut db = Connection::open(path).map_err(storage_error)?;
    db.busy_timeout(Duration::from_secs(3))
        .map_err(storage_error)?;
    db.pragma_update(None, "foreign_keys", true)
        .map_err(storage_error)?;
    if schema_version(&db)? < 6 {
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(storage_error)?;
        if schema_version(&tx)? == 0 {
            tx.execute_batch(include_str!("migrations/001-workspace.sql"))
                .map_err(storage_error)?;
        }
        if schema_version(&tx)? == 1 {
            tx.execute_batch(include_str!("migrations/002-settings.sql"))
                .map_err(storage_error)?;
        }
        if schema_version(&tx)? == 2 {
            tx.execute_batch(include_str!("migrations/003-unset-secrets.sql"))
                .map_err(storage_error)?;
        }
        if schema_version(&tx)? == 3 {
            tx.execute_batch(include_str!("migrations/004-mcp.sql"))
                .map_err(storage_error)?;
        }
        if schema_version(&tx)? == 4 {
            tx.execute_batch(include_str!("migrations/005-folder-environment.sql"))
                .map_err(storage_error)?;
        }
        if schema_version(&tx)? == 5 {
            tx.execute_batch(include_str!("migrations/006-request-presets.sql"))
                .map_err(storage_error)?;
        }
        tx.commit().map_err(storage_error)?;
    }
    Ok(db)
}

fn schema_version(db: &Connection) -> StoreResult<i64> {
    let version = db
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .map_err(storage_error)?;
    if !(0..=6).contains(&version) {
        return Err("이 저장소는 현재 앱보다 새로운 버전에서 생성되었습니다.".into());
    }
    Ok(version)
}

pub(crate) fn db_path(app: &AppHandle) -> StoreResult<PathBuf> {
    let directory = app.path().app_data_dir().map_err(storage_error)?;
    std::fs::create_dir_all(&directory).map_err(storage_error)?;
    Ok(directory.join("workspace.sqlite3"))
}

pub(crate) fn items(db: &Connection) -> StoreResult<Vec<Item>> {
    let mut stmt = db
        .prepare(
            "SELECT id, parent_id, kind, name, revision, definition, environment_id
         FROM workspace_items ORDER BY parent_id, position, id",
        )
        .map_err(storage_error)?;
    let mut rows = stmt.query([]).map_err(storage_error)?;
    let mut result = Vec::new();
    while let Some(row) = rows.next().map_err(storage_error)? {
        let kind: String = row.get(2).map_err(storage_error)?;
        let definition: Option<String> = row.get(5).map_err(storage_error)?;
        result.push(Item {
            id: row.get(0).map_err(storage_error)?,
            parent_id: row.get(1).map_err(storage_error)?,
            kind: match kind.as_str() {
                "collection" => ItemKind::Collection,
                "folder" => ItemKind::Folder,
                "request" => ItemKind::Request,
                _ => return Err("저장소에서 알 수 없는 항목을 발견했습니다.".into()),
            },
            name: row.get(3).map_err(storage_error)?,
            revision: row.get(4).map_err(storage_error)?,
            definition: definition
                .as_deref()
                .map(serde_json::from_str)
                .transpose()
                .map_err(storage_error)?,
            environment_id: row.get(6).map_err(storage_error)?,
        });
    }
    Ok(result)
}

fn missing() -> String {
    "항목을 찾을 수 없습니다. 컬렉션을 다시 읽어 주세요.".into()
}

fn item_location(db: &Connection, id: i64) -> StoreResult<(Option<i64>, String, i64)> {
    db.query_row(
        "SELECT parent_id, kind, position FROM workspace_items WHERE id = ?1",
        [id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )
    .optional()
    .map_err(storage_error)?
    .ok_or_else(missing)
}

fn check_parent(db: &Connection, id: i64, child: ItemKind) -> StoreResult<()> {
    let (_, parent, _) = item_location(db, id)?;
    if parent == "collection" || (parent == "folder" && child == ItemKind::Request) {
        return Ok(());
    }
    Err("선택한 위치에 이 항목을 저장할 수 없습니다.".into())
}

fn validate_name(name: &str) -> StoreResult<&str> {
    let name = name.trim();
    if name.is_empty() {
        return Err("이름을 입력하세요.".into());
    }
    Ok(name)
}

fn next_position(db: &Connection, parent_id: Option<i64>) -> StoreResult<i64> {
    db.query_row(
        "SELECT COALESCE(MAX(position), -1) + 1 FROM workspace_items WHERE parent_id IS ?1",
        [parent_id],
        |row| row.get(0),
    )
    .map_err(storage_error)
}

fn insert(
    db: &Connection,
    parent_id: Option<i64>,
    kind: ItemKind,
    name: &str,
    definition: Option<&str>,
) -> StoreResult<i64> {
    if let Some(id) = parent_id {
        check_parent(db, id, kind)?;
    }
    db.execute(
        "INSERT INTO workspace_items (parent_id, kind, name, position, definition)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            parent_id,
            kind.name(),
            validate_name(name)?,
            next_position(db, parent_id)?,
            definition
        ],
    )
    .map_err(storage_error)?;
    Ok(db.last_insert_rowid())
}

fn descendants(db: &Connection, id: i64) -> StoreResult<Vec<i64>> {
    let mut stmt = db
        .prepare(
            "WITH RECURSIVE children(id) AS (
           SELECT id FROM workspace_items WHERE parent_id = ?1
           UNION ALL
           SELECT item.id FROM workspace_items item JOIN children ON item.parent_id = children.id
         )
         SELECT id FROM children ORDER BY id",
        )
        .map_err(storage_error)?;
    stmt.query_map([id], |row| row.get(0))
        .map_err(storage_error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(storage_error)
}

fn reorder(db: &Connection, id: i64, direction: Direction) -> StoreResult<()> {
    let (parent, _, position) = item_location(db, id)?;
    let neighbor_query = match direction {
        Direction::Up => {
            "SELECT id, position FROM workspace_items WHERE parent_id IS ?1 AND position < ?2 ORDER BY position DESC LIMIT 1"
        }
        Direction::Down => {
            "SELECT id, position FROM workspace_items WHERE parent_id IS ?1 AND position > ?2 ORDER BY position LIMIT 1"
        }
    };
    let neighbor: Option<(i64, i64)> = db
        .query_row(neighbor_query, params![parent, position], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .optional()
        .map_err(storage_error)?;
    if let Some((other_id, other_position)) = neighbor {
        db.execute(
            "UPDATE workspace_items SET position = ?1 WHERE id = ?2",
            params![other_position, id],
        )
        .map_err(storage_error)?;
        db.execute(
            "UPDATE workspace_items SET position = ?1 WHERE id = ?2",
            params![position, other_id],
        )
        .map_err(storage_error)?;
    }
    Ok(())
}

pub(crate) fn mutate(db: &mut Connection, change: Mutation) -> StoreResult<MutationResult> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    let db: &Connection = &tx;
    let affected_id = match change {
        Mutation::CreateCollection { name } => {
            Some(insert(db, None, ItemKind::Collection, &name, None)?)
        }
        Mutation::CreateFolder { parent_id, name } => {
            Some(insert(db, Some(parent_id), ItemKind::Folder, &name, None)?)
        }
        Mutation::Rename { id, name } => {
            let (_, kind, _) = item_location(db, id)?;
            if kind == "request" {
                return Err("요청 이름은 편집기에서 저장하세요.".into());
            }
            db.execute(
                "UPDATE workspace_items SET name = ?1 WHERE id = ?2",
                params![validate_name(&name)?, id],
            )
            .map_err(storage_error)?;
            Some(id)
        }
        Mutation::SaveNew {
            parent_id,
            name,
            definition,
        } => {
            crate::request_setup::validate_storage(db, &definition.request)?;
            let definition = serde_json::to_string(&definition).map_err(storage_error)?;
            Some(insert(
                db,
                Some(parent_id),
                ItemKind::Request,
                &name,
                Some(&definition),
            )?)
        }
        Mutation::UpdateRequest {
            id,
            revision,
            name,
            definition,
        } => {
            crate::request_setup::validate_storage(db, &definition.request)?;
            let definition = serde_json::to_string(&definition).map_err(storage_error)?;
            let updated = db
                .execute(
                    "UPDATE workspace_items SET name = ?1, definition = ?2, revision = revision + 1
                 WHERE id = ?3 AND revision = ?4 AND kind = 'request'",
                    params![validate_name(&name)?, definition, id, revision],
                )
                .map_err(storage_error)?;
            if updated == 0 {
                return Err(
                    "저장된 요청이 변경되었거나 삭제되었습니다. 컬렉션을 다시 읽어 주세요.".into(),
                );
            }
            Some(id)
        }
        Mutation::Duplicate { id } => {
            let (parent, name, definition): (i64, String, String) = db.query_row(
                "SELECT parent_id, name, definition FROM workspace_items WHERE id = ?1 AND kind = 'request'",
                [id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            ).optional().map_err(storage_error)?.ok_or_else(missing)?;
            let draft: Definition = serde_json::from_str(&definition).map_err(storage_error)?;
            crate::request_setup::validate_storage(db, &draft.request)?;
            let copy = insert(
                db,
                Some(parent),
                ItemKind::Request,
                &(name + " 복사본"),
                Some(&definition),
            )?;
            crate::presets::copy(db, id, copy)?;
            Some(copy)
        }
        Mutation::Move { id, parent_id } => {
            let (current, kind, _) = item_location(db, id)?;
            if kind != "request" {
                return Err("요청을 선택하세요.".into());
            }
            if current != Some(parent_id) {
                check_parent(db, parent_id, ItemKind::Request)?;
                db.execute(
                    "UPDATE workspace_items SET parent_id = ?1, position = ?2 WHERE id = ?3",
                    params![parent_id, next_position(db, Some(parent_id))?, id],
                )
                .map_err(storage_error)?;
            }
            Some(id)
        }
        Mutation::Reorder { id, direction } => {
            reorder(db, id, direction)?;
            Some(id)
        }
        Mutation::Delete {
            id,
            descendants: mut expected,
        } => {
            item_location(db, id)?;
            expected.sort_unstable();
            if descendants(db, id)? != expected {
                return Err("삭제 범위가 변경되었습니다. 컬렉션을 다시 읽고 확인하세요.".into());
            }
            db.execute("DELETE FROM workspace_items WHERE id = ?1", [id])
                .map_err(storage_error)?;
            None
        }
        Mutation::SetEnvironment { id, environment_id } => {
            let (parent, kind, _) = item_location(db, id)?;
            let top_level = match parent {
                Some(parent) if kind == "folder" => item_location(db, parent)?.1 == "collection",
                _ => false,
            };
            if !top_level {
                return Err("환경은 컬렉션 바로 아래 폴더에만 지정할 수 있습니다.".into());
            }
            if let Some(environment) = environment_id
                && !crate::settings::environment_exists(db, environment)?
            {
                return Err("환경을 찾을 수 없습니다. 환경 목록을 다시 확인하세요.".into());
            }
            db.execute(
                "UPDATE workspace_items SET environment_id = ?1 WHERE id = ?2",
                params![environment_id, id],
            )
            .map_err(storage_error)?;
            Some(id)
        }
    };
    let items = items(db)?;
    tx.commit().map_err(storage_error)?;
    Ok(MutationResult { items, affected_id })
}

#[tauri::command]
pub(crate) async fn load_workspace(app: AppHandle) -> StoreResult<Vec<Item>> {
    tauri::async_runtime::spawn_blocking(move || items(&connect(&db_path(&app)?)?))
        .await
        .map_err(storage_error)?
}

#[tauri::command]
pub(crate) async fn change_workspace(
    app: AppHandle,
    change: Mutation,
) -> StoreResult<MutationResult> {
    tauri::async_runtime::spawn_blocking(move || mutate(&mut connect(&db_path(&app)?)?, change))
        .await
        .map_err(storage_error)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn apply(db: &mut Connection, change: Mutation) -> i64 {
        mutate(db, change).unwrap().affected_id.unwrap()
    }

    fn definition() -> Definition {
        serde_json::from_value(json!({
            "request": {
                "method": "POST", "url": "http://127.0.0.1/echo",
                "query": [{"enabled": true, "name": "tag", "value": "a"}],
                "headers": [{"enabled": true, "name": "X-Example", "value": "sample"}],
                "body": {"kind": "json", "text": "{\"ok\":true}"}
            },
            "tests": [{"kind": "json", "target": "items[0].id", "expected": "1"}]
        }))
        .unwrap()
    }

    #[test]
    fn keeps_order_location_definition_and_test_after_reopening() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("workspace.sqlite3");
        let mut db = connect(&path).unwrap();
        assert_eq!(schema_version(&db).unwrap(), 6);
        let collection = apply(
            &mut db,
            Mutation::CreateCollection {
                name: "Examples".into(),
            },
        );
        let left = apply(
            &mut db,
            Mutation::CreateFolder {
                parent_id: collection,
                name: "Left".into(),
            },
        );
        let right = apply(
            &mut db,
            Mutation::CreateFolder {
                parent_id: collection,
                name: "Right".into(),
            },
        );
        let first = apply(
            &mut db,
            Mutation::SaveNew {
                parent_id: left,
                name: "First".into(),
                definition: definition(),
            },
        );
        let copy = apply(&mut db, Mutation::Duplicate { id: first });
        apply(
            &mut db,
            Mutation::Move {
                id: first,
                parent_id: right,
            },
        );
        apply(
            &mut db,
            Mutation::Move {
                id: copy,
                parent_id: right,
            },
        );
        apply(
            &mut db,
            Mutation::Reorder {
                id: copy,
                direction: Direction::Up,
            },
        );
        apply(
            &mut db,
            Mutation::UpdateRequest {
                id: first,
                revision: 1,
                name: "Updated".into(),
                definition: definition(),
            },
        );
        assert!(
            mutate(
                &mut db,
                Mutation::UpdateRequest {
                    id: first,
                    revision: 1,
                    name: "Stale".into(),
                    definition: definition()
                }
            )
            .is_err()
        );
        drop(db);

        let mut db = connect(&path).unwrap();
        let all = items(&db).unwrap();
        let requests: Vec<_> = all
            .iter()
            .filter(|item| item.parent_id == Some(right))
            .collect();
        assert_eq!(
            requests.iter().map(|item| item.id).collect::<Vec<_>>(),
            [copy, first]
        );
        assert_eq!(requests[1].name, "Updated");
        assert_eq!(
            serde_json::to_value(requests[1].definition.as_ref().unwrap()).unwrap(),
            serde_json::to_value(definition()).unwrap(),
        );
        assert!(
            mutate(
                &mut db,
                Mutation::Delete {
                    id: right,
                    descendants: vec![first]
                }
            )
            .is_err()
        );
        assert_eq!(items(&db).unwrap().len(), 5);
        mutate(
            &mut db,
            Mutation::Delete {
                id: right,
                descendants: vec![first, copy],
            },
        )
        .unwrap();
        assert_eq!(
            items(&db)
                .unwrap()
                .iter()
                .map(|item| item.id)
                .collect::<Vec<_>>(),
            [collection, left]
        );
    }

    #[test]
    fn assigns_environments_only_to_top_level_folders() {
        let mut db = connect(Path::new(":memory:")).unwrap();
        db.execute("INSERT INTO environments (id, name) VALUES (7, 'Dev')", [])
            .unwrap();
        let collection = apply(
            &mut db,
            Mutation::CreateCollection {
                name: "Examples".into(),
            },
        );
        let folder = apply(
            &mut db,
            Mutation::CreateFolder {
                parent_id: collection,
                name: "Users".into(),
            },
        );
        let request = apply(
            &mut db,
            Mutation::SaveNew {
                parent_id: folder,
                name: "List".into(),
                definition: definition(),
            },
        );
        let environment = |db: &Connection, id: i64| {
            items(db)
                .unwrap()
                .into_iter()
                .find(|item| item.id == id)
                .unwrap()
                .environment_id
        };
        for (id, environment_id) in [(collection, Some(7)), (request, Some(7)), (folder, Some(8))] {
            assert!(mutate(&mut db, Mutation::SetEnvironment { id, environment_id }).is_err());
        }
        apply(
            &mut db,
            Mutation::SetEnvironment {
                id: folder,
                environment_id: Some(7),
            },
        );
        assert_eq!(environment(&db, folder), Some(7));
        db.execute("DELETE FROM environments WHERE id = 7", [])
            .unwrap();
        assert_eq!(environment(&db, folder), None);
    }

    #[test]
    fn reordering_rolls_back_a_partial_swap() {
        let mut db = connect(Path::new(":memory:")).unwrap();
        let first = apply(
            &mut db,
            Mutation::CreateCollection {
                name: "First".into(),
            },
        );
        let second = apply(
            &mut db,
            Mutation::CreateCollection {
                name: "Second".into(),
            },
        );
        db.execute_batch(&format!(
            "CREATE TRIGGER prevent_second_update BEFORE UPDATE ON workspace_items
             WHEN OLD.id = {second} BEGIN SELECT RAISE(ABORT, 'blocked'); END;"
        ))
        .unwrap();
        assert!(
            mutate(
                &mut db,
                Mutation::Reorder {
                    id: first,
                    direction: Direction::Down
                }
            )
            .is_err()
        );
        assert_eq!(item_location(&db, first).unwrap().2, 0);
        assert_eq!(item_location(&db, second).unwrap().2, 1);
    }

    #[test]
    fn upgrades_m2_definitions_without_an_auth_field() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("workspace.sqlite3");
        let old = Connection::open(&path).unwrap();
        old.execute_batch(include_str!("migrations/001-workspace.sql"))
            .unwrap();
        old.execute("INSERT INTO workspace_items (id, kind, name, position) VALUES (1, 'collection', 'M2', 0)", []).unwrap();
        let mut definition = serde_json::to_value(definition()).unwrap();
        definition["request"]
            .as_object_mut()
            .unwrap()
            .remove("auth");
        old.execute(
            "INSERT INTO workspace_items (parent_id, kind, name, position, definition) VALUES (1, 'request', 'Existing', 0, ?1)",
            [definition.to_string()],
        ).unwrap();
        drop(old);

        let db = connect(&path).unwrap();
        assert_eq!(schema_version(&db).unwrap(), 6);
        let reopened = items(&db).unwrap();
        let reopened = reopened[1].definition.as_ref().unwrap();
        assert!(matches!(
            reopened.request.auth,
            crate::http_contract::AuthConfig::None
        ));
        assert_eq!(reopened.tests.len(), 1);
    }
}
