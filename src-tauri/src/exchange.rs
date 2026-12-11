use super::*;
use crate::{request_setup::validate_references, settings::valid_name};
use std::collections::{HashMap, HashSet};
use std::io::Write;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Archive {
    version: u32,
    collections: Vec<Collection>,
    environments: Vec<Environment>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Collection {
    name: String,
    /// 컬렉션에 지정한 환경의 이름입니다. 가져올 때 파일의 환경, 없으면 같은 이름의 기존 환경에 연결합니다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    environment: Option<String>,
    entries: Vec<Entry>,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Entry {
    Folder {
        name: String,
        entries: Vec<Entry>,
    },
    Request {
        name: String,
        request: RequestDraft,
        tests: Vec<Assertion>,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Environment {
    name: String,
    variables: Vec<Variable>,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Variable {
    Plain { name: String, value: String },
    Secret { name: String },
}

fn children(index: &mut HashMap<Option<i64>, Vec<Item>>, parent: i64) -> StoreResult<Vec<Entry>> {
    index
        .remove(&Some(parent))
        .unwrap_or_default()
        .into_iter()
        .map(|item| {
            if let Some(def) = item.definition {
                validate_references(&def.request, |_| Ok(()))?;
                Ok(Entry::Request {
                    name: item.name,
                    request: def.request,
                    tests: def.tests,
                })
            } else {
                Ok(Entry::Folder {
                    name: item.name,
                    entries: children(index, item.id)?,
                })
            }
        })
        .collect()
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum EnvironmentSelection {
    None,
    All,
    One { id: i64 },
}

fn environment(db: &Connection, id: i64, name: String) -> StoreResult<Environment> {
    let mut stmt = db.prepare("SELECT name,plain_value FROM environment_variables WHERE environment_id=?1 ORDER BY name").map_err(storage_error)?;
    let variables = stmt
        .query_map([id], |row| {
            let name = row.get(0)?;
            Ok(match row.get(1)? {
                Some(value) => Variable::Plain { name, value },
                None => Variable::Secret { name },
            })
        })
        .map_err(storage_error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(storage_error)?;
    Ok(Environment { name, variables })
}

fn environment_names(db: &Connection) -> StoreResult<Vec<(i64, String)>> {
    db.prepare("SELECT id,name FROM environments ORDER BY id")
        .map_err(storage_error)?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(storage_error)?
        .collect::<rusqlite::Result<_>>()
        .map_err(storage_error)
}

fn archive(db: &Connection, selection: &EnvironmentSelection) -> StoreResult<Archive> {
    let mut index = HashMap::<_, Vec<_>>::new();
    for item in items(db)? {
        index.entry(item.parent_id).or_default().push(item);
    }
    let names_by_id: HashMap<i64, String> = environment_names(db)?.into_iter().collect();
    let mut collections = Vec::new();
    for item in index.remove(&None).unwrap_or_default() {
        collections.push(Collection {
            name: item.name,
            environment: item
                .environment_id
                .and_then(|id| names_by_id.get(&id).cloned()),
            entries: children(&mut index, item.id)?,
        });
    }
    let selected: Vec<(i64, String)> = match selection {
        EnvironmentSelection::None => Vec::new(),
        EnvironmentSelection::All => environment_names(db)?,
        &EnvironmentSelection::One { id } => vec![(
            id,
            db.query_row("SELECT name FROM environments WHERE id=?1", [id], |row| {
                row.get(0)
            })
            .optional()
            .map_err(storage_error)?
            .ok_or("선택한 환경을 찾을 수 없습니다.")?,
        )],
    };
    let environments = selected
        .into_iter()
        .map(|(id, name)| environment(db, id, name))
        .collect::<StoreResult<_>>()?;
    Ok(Archive {
        version: 1,
        collections,
        environments,
    })
}

fn unique_name(names: &mut HashSet<String>, name: &str) -> StoreResult<String> {
    let base = validate_name(name)?;
    let mut candidate = base.to_owned();
    let mut suffix = 2;
    while !names.insert(candidate.clone()) {
        candidate = format!("{base} ({suffix})");
        suffix += 1;
    }
    Ok(candidate)
}

fn insert_entries(db: &Connection, parent: i64, entries: Vec<Entry>) -> StoreResult<()> {
    for entry in entries {
        match entry {
            Entry::Folder { name, entries } => {
                let id = insert(db, Some(parent), ItemKind::Folder, &name, None)?;
                insert_entries(db, id, entries)?;
            }
            Entry::Request {
                name,
                request,
                tests,
            } => {
                validate_references(&request, |_| Ok(()))?;
                for row in &request.query {
                    if let Some(raw) = &row.encoded {
                        let decoded = url::form_urlencoded::parse(raw.as_bytes())
                            .next()
                            .unwrap_or_default();
                        if raw.contains(['&', '#'])
                            || raw.chars().any(char::is_control)
                            || decoded.0 != row.name
                            || decoded.1 != row.value
                        {
                            return Err("쿼리의 원본 인코딩과 편집값이 일치하지 않습니다.".into());
                        }
                    }
                }
                let definition =
                    serde_json::to_string(&Definition { request, tests }).map_err(storage_error)?;
                insert(
                    db,
                    Some(parent),
                    ItemKind::Request,
                    &name,
                    Some(&definition),
                )?;
            }
        }
    }
    Ok(())
}

fn restore(db: &mut Connection, text: &str) -> StoreResult<()> {
    #[derive(Deserialize)]
    struct Version {
        version: u32,
    }
    let invalid = |error: serde_json::Error| {
        format!(
            "JSON 형식 또는 필수 필드를 확인하세요 ({}행 {}열).",
            error.line(),
            error.column()
        )
    };
    if serde_json::from_str::<Version>(text)
        .map_err(invalid)?
        .version
        != 1
    {
        return Err("지원하지 않는 JSON 교환 버전입니다.".into());
    }
    let data: Archive = serde_json::from_str(text).map_err(invalid)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(storage_error)?;
    let names = |sql| -> StoreResult<HashSet<String>> {
        tx.prepare(sql)
            .map_err(storage_error)?
            .query_map([], |row| row.get(0))
            .map_err(storage_error)?
            .collect::<rusqlite::Result<_>>()
            .map_err(storage_error)
    };
    // 컬렉션의 환경 이름은 파일에 담긴 환경을 먼저, 없으면 같은 이름의 기존 환경을 가리킵니다.
    let mut existing_environments = HashMap::new();
    for (id, name) in environment_names(&tx)? {
        existing_environments.entry(name).or_insert(id);
    }
    let mut imported_environments = HashMap::new();
    let mut env_names = names("SELECT name FROM environments")?;
    for env in data.environments {
        let name = unique_name(&mut env_names, &env.name)?;
        tx.execute("INSERT INTO environments(name) VALUES (?1)", [&name])
            .map_err(storage_error)?;
        let id = tx.last_insert_rowid();
        imported_environments.entry(env.name).or_insert(id);
        let mut seen = HashSet::new();
        for variable in env.variables {
            let (name, value) = match variable {
                Variable::Plain { name, value } => (name, Some(value)),
                Variable::Secret { name } => (name, None),
            };
            if !valid_name(&name) || !seen.insert(name.clone()) {
                return Err("변수 이름이 잘못되었거나 중복됩니다.".into());
            }
            tx.execute("INSERT INTO environment_variables(environment_id,name,plain_value) VALUES (?1,?2,?3)",
                params![id,name,value]).map_err(storage_error)?;
        }
    }
    let mut collections = names("SELECT name FROM workspace_items WHERE parent_id IS NULL")?;
    for collection in data.collections {
        let name = unique_name(&mut collections, &collection.name)?;
        let id = insert(&tx, None, ItemKind::Collection, &name, None)?;
        let environment = collection.environment.and_then(|name| {
            imported_environments
                .get(&name)
                .or_else(|| existing_environments.get(&name))
                .copied()
        });
        if environment.is_some() {
            tx.execute(
                "UPDATE workspace_items SET environment_id=?1 WHERE id=?2",
                params![environment, id],
            )
            .map_err(storage_error)?;
        }
        insert_entries(&tx, id, collection.entries)?;
    }
    tx.commit().map_err(storage_error)
}

#[tauri::command]
pub(crate) async fn import_exchange(app: AppHandle, text: String) -> StoreResult<()> {
    tauri::async_runtime::spawn_blocking(move || restore(&mut connect(&db_path(&app)?)?, &text))
        .await
        .map_err(storage_error)?
}

/// Saves without overwriting; repeated exports within the same second get `-2`, `-3`, ...
fn persist_unique(
    mut file: tempfile::NamedTempFile,
    dir: &Path,
    base: &str,
) -> StoreResult<String> {
    for suffix in 1.. {
        let filename = match suffix {
            1 => format!("{base}.json"),
            n => format!("{base}-{n}.json"),
        };
        match file.persist_noclobber(dir.join(&filename)) {
            Ok(_) => return Ok(filename),
            Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => {
                file = error.file
            }
            Err(error) => return Err(storage_error(error)),
        }
    }
    unreachable!()
}

#[tauri::command]
pub(crate) async fn export_exchange(
    app: AppHandle,
    environments: EnvironmentSelection,
) -> StoreResult<String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut db = connect(&db_path(&app)?)?;
        let tx = db.transaction().map_err(storage_error)?;
        let data = archive(&tx, &environments)?;
        let stamp: String = tx
            .query_row(
                "SELECT strftime('%Y%m%d%H%M%S','now','localtime')",
                [],
                |row| row.get(0),
            )
            .map_err(storage_error)?;
        tx.commit().map_err(storage_error)?;
        let dir = app.path().download_dir().map_err(storage_error)?;
        let mut file = tempfile::NamedTempFile::new_in(&dir).map_err(storage_error)?;
        serde_json::to_writer_pretty(&mut file, &data).map_err(storage_error)?;
        file.flush().map_err(storage_error)?;
        persist_unique(file, &dir, &format!("api-client-{stamp}"))
    })
    .await
    .map_err(storage_error)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn one(id: i64) -> EnvironmentSelection {
        EnvironmentSelection::One { id }
    }
    fn sample() -> serde_json::Value {
        let request = json!({"kind":"request","name":"lookup","request":{
            "method":"POST","url":"{{base}}/items","auth":{"kind":"bearer","token":"{{token}}"},
            "query":[{"name":"tag","value":"/","enabled":true,"encoded":"tag=%2f"}],
            "headers":[],"body":{"kind":"json","text":"{}"}},
            "tests":[{"kind":"json","target":"items[0].id","expected":"1"}]});
        json!({"version":1,"collections":[{"name":"Demo","environment":"Local","entries":[
            {"kind":"folder","name":"Folder","entries":[request.clone()]},request]}],
            "environments":[{"name":"Local","variables":[{"kind":"plain","name":"base","value":"https://example.test"},
            {"kind":"secret","name":"token"}]}]})
    }

    #[test]
    fn round_trip_into_fresh_store_preserves_order_and_omits_secret_identifiers() {
        let mut db = connect(Path::new(":memory:")).unwrap();
        let sample = sample();
        restore(&mut db, &sample.to_string()).unwrap();
        db.execute(
            "UPDATE environment_variables SET secret_id='private-keychain-id' WHERE name='token'",
            [],
        )
        .unwrap();
        let exported = serde_json::to_value(archive(&db, &one(1)).unwrap()).unwrap();
        assert_eq!(exported, sample);
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("fresh.sqlite3");
        restore(&mut connect(&path).unwrap(), &exported.to_string()).unwrap();
        let mut fresh = connect(&path).unwrap();
        assert_eq!(
            serde_json::to_value(archive(&fresh, &one(1)).unwrap()).unwrap(),
            sample
        );
        let token = crate::settings::variable(&fresh, 1, "token")
            .unwrap()
            .unwrap();
        assert!(token.secret_id.is_none() && token.value.is_none());
        restore(&mut fresh, &exported.to_string()).unwrap();
        let copied = archive(&fresh, &one(2)).unwrap();
        assert_eq!(copied.collections[1].name, "Demo (2)");
        assert_eq!(copied.environments[0].name, "Local (2)");
        assert_eq!(
            copied.collections[1].environment.as_deref(),
            Some("Local (2)"),
            "가져온 컬렉션은 기존 환경이 아니라 함께 가져온 환경에 연결됩니다"
        );
        assert!(
            archive(&fresh, &EnvironmentSelection::None)
                .unwrap()
                .environments
                .is_empty()
        );
        let all =
            serde_json::to_value(archive(&fresh, &EnvironmentSelection::All).unwrap()).unwrap();
        let mut renamed = sample["environments"][0].clone();
        renamed["name"] = json!("Local (2)");
        assert_eq!(
            all["environments"],
            json!([sample["environments"][0], renamed])
        );
        assert!(archive(&fresh, &one(99)).is_err());
    }

    #[test]
    fn collection_environment_falls_back_to_existing_environment_by_name() {
        let mut db = connect(Path::new(":memory:")).unwrap();
        restore(&mut db, &sample().to_string()).unwrap();
        let file = json!({"version":1,"environments":[],"collections":[
            {"name":"Existing","environment":"Local","entries":[]},
            {"name":"Missing","environment":"Nowhere","entries":[]},
            {"name":"Plain","entries":[]}]});
        restore(&mut db, &file.to_string()).unwrap();
        let environments: HashMap<_, _> = items(&db)
            .unwrap()
            .into_iter()
            .filter(|item| item.parent_id.is_none())
            .map(|item| (item.name, item.environment_id))
            .collect();
        assert_eq!(environments["Existing"], Some(1));
        assert_eq!(environments["Missing"], None);
        assert_eq!(environments["Plain"], None);
        let exported =
            serde_json::to_value(archive(&db, &EnvironmentSelection::None).unwrap()).unwrap();
        assert_eq!(
            exported["collections"][3],
            json!({"name":"Plain","entries":[]})
        );
    }

    #[test]
    fn exports_with_the_same_timestamp_do_not_overwrite_each_other() {
        let dir = tempfile::tempdir().unwrap();
        let names: Vec<_> = (0..3)
            .map(|_| {
                let file = tempfile::NamedTempFile::new_in(dir.path()).unwrap();
                persist_unique(file, dir.path(), "api-client-20261211093000").unwrap()
            })
            .collect();
        assert_eq!(
            names,
            [
                "api-client-20261211093000.json",
                "api-client-20261211093000-2.json",
                "api-client-20261211093000-3.json"
            ]
        );
    }

    #[test]
    fn invalid_imports_do_not_partially_modify_existing_data() {
        let mut db = connect(Path::new(":memory:")).unwrap();
        let original = sample();
        restore(&mut db, &original.to_string()).unwrap();
        let mut bad = original.clone();
        bad["collections"][0]["entries"][1]["request"]["auth"]["token"] = json!("literal-token");
        for invalid in [
            "{".into(),
            json!({"version":2}).to_string(),
            json!({"version":1}).to_string(),
            bad.to_string(),
        ] {
            assert!(restore(&mut db, &invalid).is_err());
            assert_eq!(
                serde_json::to_value(archive(&db, &one(1)).unwrap()).unwrap(),
                original
            );
            assert!(!crate::settings::environment_exists(&db, 2).unwrap());
        }
    }
}
