//! 저장된 요청마다 쿼리 파라미터와 본문 값을 이름 붙여 보관합니다.

use rusqlite::{Connection, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::{
    http_contract::{RequestBody, RequestField},
    workspace::{StoreResult, connect, db_path, storage_error},
};

#[derive(Deserialize, Serialize)]
pub(crate) struct PresetValues {
    pub(crate) query: Vec<RequestField>,
    pub(crate) body: RequestBody,
}

#[derive(Serialize)]
pub(crate) struct Preset {
    pub(crate) id: i64,
    pub(crate) name: String,
    pub(crate) values: PresetValues,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum PresetChange {
    /// 같은 이름이 있으면 값을 덮어씁니다.
    Save {
        request_id: i64,
        name: String,
        values: PresetValues,
    },
    Delete {
        request_id: i64,
        id: i64,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PresetResult {
    pub(crate) presets: Vec<Preset>,
    pub(crate) affected_id: Option<i64>,
}

pub(crate) fn presets(db: &Connection, request_id: i64) -> StoreResult<Vec<Preset>> {
    let mut stmt = db
        .prepare(
            "SELECT id, name, content FROM request_presets WHERE request_id = ?1 ORDER BY name, id",
        )
        .map_err(storage_error)?;
    let mut rows = stmt.query([request_id]).map_err(storage_error)?;
    let mut result = Vec::new();
    while let Some(row) = rows.next().map_err(storage_error)? {
        let content: String = row.get(2).map_err(storage_error)?;
        result.push(Preset {
            id: row.get(0).map_err(storage_error)?,
            name: row.get(1).map_err(storage_error)?,
            values: serde_json::from_str(&content).map_err(storage_error)?,
        });
    }
    Ok(result)
}

fn check_request(db: &Connection, request_id: i64) -> StoreResult<()> {
    let exists: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM workspace_items WHERE id = ?1 AND kind = 'request')",
            [request_id],
            |row| row.get(0),
        )
        .map_err(storage_error)?;
    if exists {
        Ok(())
    } else {
        Err("저장된 요청을 찾을 수 없습니다. 컬렉션을 다시 읽어 주세요.".into())
    }
}

pub(crate) fn change(db: &mut Connection, change: PresetChange) -> StoreResult<PresetResult> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    let (request_id, affected_id) = match change {
        PresetChange::Save {
            request_id,
            name,
            values,
        } => {
            check_request(&tx, request_id)?;
            let name = name.trim();
            if name.is_empty() {
                return Err("저장할 값의 이름을 입력하세요.".into());
            }
            let content = serde_json::to_string(&values).map_err(storage_error)?;
            let id: i64 = tx
                .query_row(
                    "INSERT INTO request_presets (request_id, name, content) VALUES (?1, ?2, ?3)
                     ON CONFLICT (request_id, name) DO UPDATE SET content = excluded.content
                     RETURNING id",
                    params![request_id, name, content],
                    |row| row.get(0),
                )
                .map_err(storage_error)?;
            (request_id, Some(id))
        }
        PresetChange::Delete { request_id, id } => {
            let deleted = tx
                .execute(
                    "DELETE FROM request_presets WHERE id = ?1 AND request_id = ?2",
                    [id, request_id],
                )
                .map_err(storage_error)?;
            if deleted == 0 {
                return Err("저장된 값을 찾을 수 없습니다. 목록을 다시 확인하세요.".into());
            }
            (request_id, None)
        }
    };
    let presets = presets(&tx, request_id)?;
    tx.commit().map_err(storage_error)?;
    Ok(PresetResult {
        presets,
        affected_id,
    })
}

/// 요청을 복제할 때 보관한 값도 함께 복사합니다.
pub(crate) fn copy(db: &Connection, from: i64, to: i64) -> StoreResult<()> {
    db.execute(
        "INSERT INTO request_presets (request_id, name, content)
         SELECT ?2, name, content FROM request_presets WHERE request_id = ?1 ORDER BY id",
        [from, to],
    )
    .map_err(storage_error)?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn load_presets(app: AppHandle, request_id: i64) -> StoreResult<Vec<Preset>> {
    tauri::async_runtime::spawn_blocking(move || {
        let db = connect(&db_path(&app)?)?;
        check_request(&db, request_id)?;
        presets(&db, request_id)
    })
    .await
    .map_err(storage_error)?
}

#[tauri::command]
pub(crate) async fn change_presets(
    app: AppHandle,
    change: PresetChange,
) -> StoreResult<PresetResult> {
    tauri::async_runtime::spawn_blocking(move || {
        self::change(&mut connect(&db_path(&app)?)?, change)
    })
    .await
    .map_err(storage_error)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::{Mutation, mutate};
    use serde_json::json;
    use std::path::Path;

    fn values(city: &str) -> PresetValues {
        serde_json::from_value(json!({
            "query": [{"enabled": true, "name": "city", "value": city}],
            "body": {"kind": "none"}
        }))
        .unwrap()
    }

    fn save(
        db: &mut Connection,
        request_id: i64,
        name: &str,
        city: &str,
    ) -> StoreResult<PresetResult> {
        change(
            db,
            PresetChange::Save {
                request_id,
                name: name.into(),
                values: values(city),
            },
        )
    }

    fn city(preset: &Preset) -> &str {
        &preset.values.query[0].value
    }

    #[test]
    fn saves_overwrites_copies_and_removes_presets_with_their_request() {
        let mut db = connect(Path::new(":memory:")).unwrap();
        let created =
            |db: &mut Connection, change| mutate(db, change).unwrap().affected_id.unwrap();
        let collection = created(
            &mut db,
            Mutation::CreateCollection {
                name: "Address".into(),
            },
        );
        let definition = serde_json::from_value(json!({
            "request": {"method": "GET", "url": "http://127.0.0.1/address", "query": [], "headers": [],
                        "body": {"kind": "none"}}
        }))
        .unwrap();
        let request = created(
            &mut db,
            Mutation::SaveNew {
                parent_id: collection,
                name: "Lookup".into(),
                definition,
            },
        );

        assert!(save(&mut db, collection, "A", "Seoul").is_err());
        assert!(save(&mut db, request, "  ", "Seoul").is_err());
        let a = save(&mut db, request, " A주소 ", "Seoul")
            .unwrap()
            .affected_id
            .unwrap();
        save(&mut db, request, "B주소", "Busan").unwrap();
        let overwritten = save(&mut db, request, "A주소", "Incheon").unwrap();
        assert_eq!(overwritten.affected_id, Some(a));
        assert_eq!(
            overwritten
                .presets
                .iter()
                .map(|preset| (preset.name.as_str(), city(preset)))
                .collect::<Vec<_>>(),
            [("A주소", "Incheon"), ("B주소", "Busan")]
        );

        let copy = created(&mut db, Mutation::Duplicate { id: request });
        assert_eq!(presets(&db, copy).unwrap().len(), 2);

        let remaining = change(
            &mut db,
            PresetChange::Delete {
                request_id: request,
                id: a,
            },
        )
        .unwrap();
        assert_eq!(remaining.presets.len(), 1);
        assert!(
            change(
                &mut db,
                PresetChange::Delete {
                    request_id: copy,
                    id: a
                }
            )
            .is_err()
        );

        mutate(
            &mut db,
            Mutation::Delete {
                id: request,
                descendants: vec![],
            },
        )
        .unwrap();
        let orphans: i64 = db
            .query_row(
                "SELECT COUNT(*) FROM request_presets WHERE request_id = ?1",
                [request],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(orphans, 0);
        assert_eq!(presets(&db, copy).unwrap().len(), 2);
    }
}
