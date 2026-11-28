use std::{
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

use rusqlite::{Connection, params};
use serde::Serialize;
use tauri::AppHandle;

use crate::{
    http_contract::{HttpResponse, RequestError},
    workspace::{StoreResult, connect, db_path, storage_error},
};

pub(crate) fn timestamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub(crate) struct ExecutionMetadata {
    pub request_id: Option<i64>,
    pub started_at_ms: u64,
    pub method: String,
    pub host: Option<String>,
    pub elapsed_ms: u64,
}

pub(crate) fn record(
    db_path: &Path,
    run: ExecutionMetadata,
    outcome: Result<&HttpResponse, &RequestError>,
) -> StoreResult<()> {
    let db = connect(db_path)?;
    let (status, error_kind) = match outcome {
        Ok(response) => (Some(response.status), None),
        Err(error) => (None, Some(error.kind.code())),
    };
    db.execute(
        "INSERT INTO execution_history (request_id, started_at_ms, method, host, status, error_kind, elapsed_ms)
         VALUES ((SELECT id FROM workspace_items WHERE id = ?1 AND kind = 'request'), ?2, ?3, ?4, ?5, ?6, ?7)",
        params![run.request_id, i64::try_from(run.started_at_ms).map_err(storage_error)?, run.method, run.host, status, error_kind, i64::try_from(run.elapsed_ms).map_err(storage_error)?],
    ).map_err(storage_error)?;
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Entry {
    id: i64,
    request_id: Option<i64>,
    started_at_ms: i64,
    method: String,
    host: Option<String>,
    status: Option<u16>,
    error_kind: Option<String>,
    elapsed_ms: i64,
}

pub(crate) fn list(db: &Connection) -> StoreResult<Vec<Entry>> {
    let mut stmt = db
        .prepare(
            "SELECT id, request_id, started_at_ms, method, host, status, error_kind, elapsed_ms
         FROM execution_history ORDER BY started_at_ms DESC, id DESC",
        )
        .map_err(storage_error)?;
    stmt.query_map([], |row| {
        Ok(Entry {
            id: row.get(0)?,
            request_id: row.get(1)?,
            started_at_ms: row.get(2)?,
            method: row.get(3)?,
            host: row.get(4)?,
            status: row.get(5)?,
            error_kind: row.get(6)?,
            elapsed_ms: row.get(7)?,
        })
    })
    .map_err(storage_error)?
    .collect::<rusqlite::Result<Vec<_>>>()
    .map_err(storage_error)
}

#[tauri::command]
pub(crate) async fn load_history(app: AppHandle) -> StoreResult<Vec<Entry>> {
    tauri::async_runtime::spawn_blocking(move || list(&connect(&db_path(&app)?)?))
        .await
        .map_err(storage_error)?
}

#[tauri::command]
pub(crate) async fn delete_history(app: AppHandle, id: Option<i64>) -> StoreResult<Vec<Entry>> {
    tauri::async_runtime::spawn_blocking(move || delete_entries(&mut connect(&db_path(&app)?)?, id))
        .await
        .map_err(storage_error)?
}

fn delete_entries(db: &mut Connection, id: Option<i64>) -> StoreResult<Vec<Entry>> {
    let tx = db.transaction().map_err(storage_error)?;
    if let Some(id) = id {
        tx.execute("DELETE FROM execution_history WHERE id = ?1", [id])
            .map_err(storage_error)?;
    } else {
        tx.execute("DELETE FROM execution_history", [])
            .map_err(storage_error)?;
    }
    let entries = list(&tx)?;
    tx.commit().map_err(storage_error)?;
    Ok(entries)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::http_contract::ErrorKind;

    #[test]
    fn persists_metadata_only_and_clearing_history_keeps_requests() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("workspace.sqlite3");
        let db = connect(&path).unwrap();
        db.execute_batch(
            "INSERT INTO workspace_items (id, kind, name, position) VALUES (1, 'collection', 'Existing', 0);
             INSERT INTO workspace_items (id, parent_id, kind, name, position, definition) VALUES
             (2, 1, 'request', 'Keep', 0, '{}'), (3, 1, 'request', 'Delete', 1, '{}');",
        ).unwrap();
        let marker = "m3-sensitive-error-detail-marker";
        let error = RequestError::new(ErrorKind::Connection, marker);
        for id in [2_i64, 3] {
            record(
                &path,
                ExecutionMetadata {
                    request_id: Some(id),
                    started_at_ms: id as u64,
                    method: "GET".into(),
                    host: Some("example.test".into()),
                    elapsed_ms: 30,
                },
                Err(&error),
            )
            .unwrap();
        }
        db.execute("DELETE FROM workspace_items WHERE id = 3", [])
            .unwrap();
        drop(db);

        let mut db = connect(&path).unwrap();
        let entries = list(&db).unwrap();
        assert_eq!(entries.len(), 2);
        assert!(entries[0].request_id.is_none());
        assert_eq!(entries[1].request_id, Some(2));
        assert_eq!(entries[0].error_kind.as_deref(), Some("connection"));
        assert!(
            !std::fs::read(&path)
                .unwrap()
                .windows(marker.len())
                .any(|s| s == marker.as_bytes())
        );
        assert_eq!(
            delete_entries(&mut db, Some(entries[0].id)).unwrap().len(),
            1
        );
        assert!(delete_entries(&mut db, None).unwrap().is_empty());
        assert!(
            db.query_row(
                "SELECT EXISTS(SELECT 1 FROM workspace_items WHERE id = 2)",
                [],
                |row| row.get::<_, bool>(0)
            )
            .unwrap()
        );
    }
}
