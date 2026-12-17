use super::*;
use crate::{
    credentials::{CredentialStore, SystemCredentialStore},
    request_setup::validate_references,
    settings::{queue_cleanup, valid_name},
};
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
    Plain {
        name: String,
        value: String,
    },
    /// 사용자가 비밀값 포함을 고른 경우에만 `value`가 들어 있습니다.
    Secret {
        name: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        value: Option<String>,
    },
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
    /// 내보내는 컬렉션에 지정된 환경만 담습니다.
    Linked,
    One {
        id: i64,
    },
}

/// `secrets`가 있으면 비밀 변수의 값을 키체인에서 읽어 함께 담습니다.
fn environment(
    db: &Connection,
    secrets: Option<&dyn CredentialStore>,
    id: i64,
    name: String,
) -> StoreResult<Environment> {
    let mut stmt = db.prepare("SELECT name,plain_value,secret_id FROM environment_variables WHERE environment_id=?1 ORDER BY name").map_err(storage_error)?;
    let rows = stmt
        .query_map([id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        })
        .map_err(storage_error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(storage_error)?;
    let variables = rows
        .into_iter()
        .map(|(name, plain, secret_id)| {
            Ok(match plain {
                Some(value) => Variable::Plain { name, value },
                None => Variable::Secret {
                    value: match (secrets, secret_id) {
                        (Some(store), Some(id)) => store.read(&id)?,
                        _ => None,
                    },
                    name,
                },
            })
        })
        .collect::<StoreResult<_>>()?;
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

/// `only`이 있으면 그 ID의 컬렉션만 저장된 순서대로 담습니다. 없으면 모든 컬렉션을 담습니다.
fn archive(
    db: &Connection,
    selection: &EnvironmentSelection,
    secrets: Option<&dyn CredentialStore>,
    only: Option<&[i64]>,
) -> StoreResult<Archive> {
    let mut index = HashMap::<_, Vec<_>>::new();
    for item in items(db)? {
        index.entry(item.parent_id).or_default().push(item);
    }
    let names_by_id: HashMap<i64, String> = environment_names(db)?.into_iter().collect();
    let roots = index.remove(&None).unwrap_or_default();
    if let Some(ids) = only {
        if ids
            .iter()
            .any(|id| !roots.iter().any(|item| item.id == *id))
        {
            return Err("선택한 컬렉션을 찾을 수 없습니다. 목록을 다시 확인하세요.".into());
        }
    }
    let mut collections = Vec::new();
    let mut linked = HashSet::new();
    for item in roots {
        if only.is_some_and(|ids| !ids.contains(&item.id)) {
            continue;
        }
        if let Some(id) = item
            .environment_id
            .filter(|id| names_by_id.contains_key(id))
        {
            linked.insert(id);
        }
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
        EnvironmentSelection::Linked => environment_names(db)?
            .into_iter()
            .filter(|(id, _)| linked.contains(id))
            .collect(),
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
        .map(|(id, name)| environment(db, secrets, id, name))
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

fn parse(text: &str) -> StoreResult<Archive> {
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
    serde_json::from_str(text).map_err(invalid)
}

/// 가져올 항목을 고르는 창에 보여 줄 파일 내용 요약입니다.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Preview {
    collections: Vec<CollectionSummary>,
    environments: Vec<EnvironmentSummary>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct CollectionSummary {
    name: String,
    environment: Option<String>,
    requests: usize,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
struct EnvironmentSummary {
    name: String,
    variables: usize,
    /// 비밀 변수의 수와, 그중 값이 들어 있는 수입니다.
    secrets: usize,
    secret_values: usize,
}

fn count_requests(entries: &[Entry]) -> usize {
    entries
        .iter()
        .map(|entry| match entry {
            Entry::Folder { entries, .. } => count_requests(entries),
            Entry::Request { .. } => 1,
        })
        .sum()
}

fn preview(text: &str) -> StoreResult<Preview> {
    let data = parse(text)?;
    Ok(Preview {
        collections: data
            .collections
            .into_iter()
            .map(|collection| CollectionSummary {
                requests: count_requests(&collection.entries),
                name: collection.name,
                environment: collection.environment,
            })
            .collect(),
        environments: data
            .environments
            .into_iter()
            .map(|env| EnvironmentSummary {
                variables: env.variables.len(),
                secrets: env
                    .variables
                    .iter()
                    .filter(|variable| matches!(variable, Variable::Secret { .. }))
                    .count(),
                secret_values: env
                    .variables
                    .iter()
                    .filter(|variable| matches!(variable, Variable::Secret { value: Some(_), .. }))
                    .count(),
                name: env.name,
            })
            .collect(),
    })
}

/// 파일의 컬렉션과 환경 중 가져올 항목의 순번입니다(0부터).
#[derive(Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ImportSelection {
    collections: Vec<usize>,
    environments: Vec<usize>,
}

/// `selection`이 없으면 파일의 모든 항목을 가져옵니다.
/// 파일에 비밀값이 들어 있으면 키체인에 저장합니다. 가져오기에 실패하면 새로 저장한 비밀값을 지웁니다.
fn restore(
    db: &mut Connection,
    credentials: &impl CredentialStore,
    text: &str,
    selection: Option<&ImportSelection>,
) -> StoreResult<()> {
    let mut created = Vec::new();
    let outcome = restore_data(db, credentials, text, selection, &mut created);
    if outcome.is_err() {
        for id in created {
            if credentials.remove(&id).is_err() {
                let _ = queue_cleanup(db, &id);
            }
        }
    }
    outcome
}

fn restore_data(
    db: &mut Connection,
    credentials: &impl CredentialStore,
    text: &str,
    selection: Option<&ImportSelection>,
    created: &mut Vec<String>,
) -> StoreResult<()> {
    let mut data = parse(text)?;
    if let Some(selection) = selection {
        if selection.collections.is_empty() && selection.environments.is_empty() {
            return Err("가져올 컬렉션이나 환경을 선택하세요.".into());
        }
        if selection
            .collections
            .iter()
            .any(|&i| i >= data.collections.len())
            || selection
                .environments
                .iter()
                .any(|&i| i >= data.environments.len())
        {
            return Err("선택한 항목이 파일에 없습니다. 파일을 다시 선택하세요.".into());
        }
        let keep = |indices: &[usize], i: &usize| indices.contains(i);
        data.collections = data
            .collections
            .into_iter()
            .enumerate()
            .filter(|(i, _)| keep(&selection.collections, i))
            .map(|(_, collection)| collection)
            .collect();
        data.environments = data
            .environments
            .into_iter()
            .enumerate()
            .filter(|(i, _)| keep(&selection.environments, i))
            .map(|(_, env)| env)
            .collect();
    }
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
            let (name, plain, secret) = match variable {
                Variable::Plain { name, value } => (name, Some(value), None),
                Variable::Secret { name, value } => (name, None, value),
            };
            if !valid_name(&name) || !seen.insert(name.clone()) {
                return Err("변수 이름이 잘못되었거나 중복됩니다.".into());
            }
            let secret_id = match secret {
                Some(value) => {
                    let key = uuid::Uuid::new_v4().to_string();
                    credentials.write(&key, &value)?;
                    created.push(key.clone());
                    Some(key)
                }
                None => None,
            };
            tx.execute("INSERT INTO environment_variables(environment_id,name,plain_value,secret_id) VALUES (?1,?2,?3,?4)",
                params![id,name,plain,secret_id]).map_err(storage_error)?;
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
pub(crate) fn preview_exchange(text: String) -> StoreResult<Preview> {
    preview(&text)
}

#[tauri::command]
pub(crate) async fn import_exchange(
    app: AppHandle,
    text: String,
    selection: Option<ImportSelection>,
) -> StoreResult<()> {
    let credentials = SystemCredentialStore::new(&app.config().identifier);
    tauri::async_runtime::spawn_blocking(move || {
        restore(
            &mut connect(&db_path(&app)?)?,
            &credentials,
            &text,
            selection.as_ref(),
        )
    })
    .await
    .map_err(storage_error)?
}

/// `collections`가 없으면 모든 컬렉션을 내보냅니다.
#[tauri::command]
pub(crate) async fn export_exchange(
    app: AppHandle,
    environments: EnvironmentSelection,
    include_secrets: bool,
    collections: Option<Vec<i64>>,
) -> StoreResult<String> {
    let credentials = SystemCredentialStore::new(&app.config().identifier);
    tauri::async_runtime::spawn_blocking(move || {
        let mut db = connect(&db_path(&app)?)?;
        let tx = db.transaction().map_err(storage_error)?;
        let secrets: Option<&dyn CredentialStore> = include_secrets.then_some(&credentials);
        let data = archive(&tx, &environments, secrets, collections.as_deref())?;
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
        let version = &app.package_info().version;
        let filename = format!("api-client-{stamp}-{version}.json");
        // 같은 이름의 파일이 이미 있으면 덮어쓰지 않고 실패합니다.
        file.persist_noclobber(dir.join(&filename))
            .map_err(storage_error)?;
        Ok(filename)
    })
    .await
    .map_err(storage_error)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::credentials::tests::Vault;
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
        restore(&mut db, &Vault::default(), &sample.to_string(), None).unwrap();
        db.execute(
            "UPDATE environment_variables SET secret_id='private-keychain-id' WHERE name='token'",
            [],
        )
        .unwrap();
        let exported = serde_json::to_value(archive(&db, &one(1), None, None).unwrap()).unwrap();
        assert_eq!(exported, sample);
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("fresh.sqlite3");
        restore(
            &mut connect(&path).unwrap(),
            &Vault::default(),
            &exported.to_string(),
            None,
        )
        .unwrap();
        let mut fresh = connect(&path).unwrap();
        assert_eq!(
            serde_json::to_value(archive(&fresh, &one(1), None, None).unwrap()).unwrap(),
            sample
        );
        let token = crate::settings::variable(&fresh, 1, "token")
            .unwrap()
            .unwrap();
        assert!(token.secret_id.is_none() && token.value.is_none());
        restore(&mut fresh, &Vault::default(), &exported.to_string(), None).unwrap();
        let copied = archive(&fresh, &one(2), None, None).unwrap();
        assert_eq!(copied.collections[1].name, "Demo (2)");
        assert_eq!(copied.environments[0].name, "Local (2)");
        assert_eq!(
            copied.collections[1].environment.as_deref(),
            Some("Local (2)"),
            "가져온 컬렉션은 기존 환경이 아니라 함께 가져온 환경에 연결됩니다"
        );
        assert!(
            archive(&fresh, &EnvironmentSelection::None, None, None)
                .unwrap()
                .environments
                .is_empty()
        );
        // 두 컬렉션이 각각 원래 환경과 함께 가져온 환경을 가리키므로 둘 다 담깁니다.
        let linked = serde_json::to_value(
            archive(&fresh, &EnvironmentSelection::Linked, None, None).unwrap(),
        )
        .unwrap();
        let mut renamed = sample["environments"][0].clone();
        renamed["name"] = json!("Local (2)");
        assert_eq!(
            linked["environments"],
            json!([sample["environments"][0], renamed])
        );
        assert!(archive(&fresh, &one(99), None, None).is_err());
    }

    #[test]
    fn collection_environment_falls_back_to_existing_environment_by_name() {
        let mut db = connect(Path::new(":memory:")).unwrap();
        restore(&mut db, &Vault::default(), &sample().to_string(), None).unwrap();
        let file = json!({"version":1,"environments":[],"collections":[
            {"name":"Existing","environment":"Local","entries":[]},
            {"name":"Missing","environment":"Nowhere","entries":[]},
            {"name":"Plain","entries":[]}]});
        restore(&mut db, &Vault::default(), &file.to_string(), None).unwrap();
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
            serde_json::to_value(archive(&db, &EnvironmentSelection::None, None, None).unwrap())
                .unwrap();
        assert_eq!(
            exported["collections"][3],
            json!({"name":"Plain","entries":[]})
        );
    }

    #[test]
    fn invalid_imports_do_not_partially_modify_existing_data() {
        let mut db = connect(Path::new(":memory:")).unwrap();
        let original = sample();
        restore(&mut db, &Vault::default(), &original.to_string(), None).unwrap();
        let mut bad = original.clone();
        bad["collections"][0]["entries"][1]["request"]["auth"]["token"] = json!("literal-token");
        for invalid in [
            "{".into(),
            json!({"version":2}).to_string(),
            json!({"version":1}).to_string(),
            bad.to_string(),
        ] {
            assert!(restore(&mut db, &Vault::default(), &invalid, None).is_err());
            assert_eq!(
                serde_json::to_value(archive(&db, &one(1), None, None).unwrap()).unwrap(),
                original
            );
            assert!(!crate::settings::environment_exists(&db, 2).unwrap());
        }
    }

    #[test]
    fn secret_values_are_exported_only_on_request_and_imported_into_the_keychain() {
        let mut db = connect(Path::new(":memory:")).unwrap();
        let vault = Vault::default();
        restore(&mut db, &vault, &sample().to_string(), None).unwrap();
        vault.write("token-id", "real-token").unwrap();
        db.execute(
            "UPDATE environment_variables SET secret_id='token-id' WHERE name='token'",
            [],
        )
        .unwrap();
        let secret = |archive: &Archive| {
            serde_json::to_value(&archive.environments[0].variables[1]).unwrap()
        };
        assert_eq!(
            secret(&archive(&db, &one(1), None, None).unwrap()),
            json!({"kind":"secret","name":"token"})
        );
        let full = archive(&db, &one(1), Some(&vault), None).unwrap();
        assert_eq!(
            secret(&full),
            json!({"kind":"secret","name":"token","value":"real-token"})
        );

        let fresh_vault = Vault::default();
        let mut fresh = connect(Path::new(":memory:")).unwrap();
        let text = serde_json::to_string(&full).unwrap();
        restore(&mut fresh, &fresh_vault, &text, None).unwrap();
        let token = crate::settings::variable(&fresh, 1, "token")
            .unwrap()
            .unwrap();
        assert!(token.value.is_none());
        let key = token
            .secret_id
            .expect("가져온 비밀값은 키체인에 저장됩니다");
        assert_eq!(
            fresh_vault.read(&key).unwrap().as_deref(),
            Some("real-token")
        );

        // 가져오기가 실패하면 새로 저장한 비밀값을 남기지 않습니다.
        let mut bad: serde_json::Value = serde_json::from_str(&text).unwrap();
        bad["collections"][0]["entries"][1]["request"]["auth"]["token"] = json!("literal-token");
        assert!(restore(&mut fresh, &fresh_vault, &bad.to_string(), None).is_err());
        assert_eq!(fresh_vault.values.borrow().len(), 1);
    }

    fn two_collections() -> serde_json::Value {
        let mut file = sample();
        file["collections"]
            .as_array_mut()
            .unwrap()
            .push(json!({"name":"Other","entries":[]}));
        file["environments"].as_array_mut().unwrap().push(
            json!({"name":"Remote","variables":[{"kind":"secret","name":"key","value":"remote-key"}]}),
        );
        file
    }

    #[test]
    fn preview_summarizes_collections_and_environments() {
        let summary = preview(&two_collections().to_string()).unwrap();
        assert_eq!(
            serde_json::to_value(&summary).unwrap(),
            json!({
                "collections":[
                    {"name":"Demo","environment":"Local","requests":2},
                    {"name":"Other","environment":null,"requests":0}],
                "environments":[
                    {"name":"Local","variables":2,"secrets":1,"secretValues":0},
                    {"name":"Remote","variables":1,"secrets":1,"secretValues":1}]
            })
        );
        assert!(preview(&json!({"version":2}).to_string()).is_err());
    }

    #[test]
    fn import_keeps_only_selected_collections_and_environments() {
        let mut db = connect(Path::new(":memory:")).unwrap();
        let vault = Vault::default();
        let selection = ImportSelection {
            collections: vec![1],
            environments: vec![0],
        };
        restore(
            &mut db,
            &vault,
            &two_collections().to_string(),
            Some(&selection),
        )
        .unwrap();
        let names: Vec<_> = items(&db)
            .unwrap()
            .into_iter()
            .map(|item| item.name)
            .collect();
        assert_eq!(names, ["Other"]);
        let local = archive(&db, &one(1), None, None).unwrap();
        assert_eq!(local.environments[0].name, "Local");
        assert!(
            !crate::settings::environment_exists(&db, 2).unwrap(),
            "선택하지 않은 Remote 환경은 가져오지 않습니다"
        );
        assert!(
            vault.values.borrow().is_empty(),
            "선택하지 않은 환경의 비밀값은 키체인에 저장하지 않습니다"
        );

        // 함께 가져오지 않은 환경은 같은 이름의 기존 환경에 연결합니다.
        let selection = ImportSelection {
            collections: vec![0],
            environments: vec![],
        };
        restore(
            &mut db,
            &vault,
            &two_collections().to_string(),
            Some(&selection),
        )
        .unwrap();
        let demo = items(&db)
            .unwrap()
            .into_iter()
            .find(|item| item.name == "Demo")
            .unwrap();
        assert_eq!(demo.environment_id, Some(1));

        for invalid in [
            ImportSelection::default(),
            ImportSelection {
                collections: vec![2],
                environments: vec![],
            },
        ] {
            assert!(
                restore(
                    &mut db,
                    &vault,
                    &two_collections().to_string(),
                    Some(&invalid)
                )
                .is_err()
            );
        }
        assert_eq!(
            items(&db)
                .unwrap()
                .iter()
                .filter(|item| item.parent_id.is_none())
                .count(),
            2
        );
    }

    #[test]
    fn export_includes_only_selected_collections() {
        let mut db = connect(Path::new(":memory:")).unwrap();
        restore(
            &mut db,
            &Vault::default(),
            &two_collections().to_string(),
            None,
        )
        .unwrap();
        let roots: Vec<_> = items(&db)
            .unwrap()
            .into_iter()
            .filter(|item| item.parent_id.is_none())
            .map(|item| item.id)
            .collect();
        let only_other =
            archive(&db, &EnvironmentSelection::None, None, Some(&roots[1..])).unwrap();
        assert_eq!(
            serde_json::to_value(&only_other.collections).unwrap(),
            json!([{"name":"Other","entries":[]}])
        );
        let reversed = [roots[1], roots[0]];
        let both = archive(&db, &EnvironmentSelection::None, None, Some(&reversed)).unwrap();
        assert_eq!(
            both.collections
                .iter()
                .map(|c| c.name.as_str())
                .collect::<Vec<_>>(),
            ["Demo", "Other"],
            "선택 순서와 관계없이 저장된 순서를 따릅니다"
        );
        assert!(archive(&db, &EnvironmentSelection::None, None, Some(&[999])).is_err());

        // 컬렉션에 지정된 환경만 고르면, 내보내는 컬렉션이 가리키는 환경만 담깁니다.
        let names = |archive: Archive| -> Vec<String> {
            archive
                .environments
                .into_iter()
                .map(|env| env.name)
                .collect()
        };
        let linked = |only: &[i64]| {
            names(archive(&db, &EnvironmentSelection::Linked, None, Some(only)).unwrap())
        };
        assert_eq!(linked(&roots[..1]), ["Local"]);
        assert!(
            linked(&roots[1..]).is_empty(),
            "환경을 지정하지 않은 컬렉션만 내보내면 환경이 없습니다"
        );
        assert!(linked(&[]).is_empty());
        assert_eq!(
            names(archive(&db, &EnvironmentSelection::Linked, None, None).unwrap()),
            ["Local"],
            "어느 컬렉션도 가리키지 않는 Remote 환경은 빠집니다"
        );
        let folder = items(&db)
            .unwrap()
            .into_iter()
            .find(|item| item.name == "Folder")
            .unwrap();
        assert!(archive(&db, &EnvironmentSelection::None, None, Some(&[folder.id])).is_err());
    }
}
