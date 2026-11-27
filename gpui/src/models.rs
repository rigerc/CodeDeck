//! Server contract boundary. Keep unrecognized fields in the original JSON for lossless CAS edits.
use serde::Deserialize;
use serde_json::Value;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    pub revision: u64,
    pub data: Option<AppData>,
    pub processes: Vec<ProcessRun>,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppData {
    pub projects: Vec<Project>,
    pub editors: Vec<Value>,
    pub project_templates: Vec<Value>,
    pub workspaces: Vec<Value>,
    pub settings: serde_json::Map<String, Value>,
}
#[derive(Debug, Deserialize)]
pub struct Project {
    pub id: String,
    pub path: String,
    pub commands: Vec<Value>,
    pub todos: Vec<Value>,
}
#[derive(Debug, Deserialize)]
pub struct ProcessRun {
    pub id: String,
    pub status: String,
    pub logs: Vec<String>,
}
#[derive(Debug, Deserialize)]
pub struct StorageOverview {
    pub scans: Vec<StorageScan>,
    pub disks: Vec<Disk>,
    pub jobs: Vec<Value>,
    pub cleanup: Vec<Value>,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageScan {
    pub root: String,
    pub project_id: String,
    pub logical_bytes: u64,
    pub partial: bool,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Disk {
    pub path: String,
    pub total_bytes: u64,
    pub free_bytes: u64,
}

pub fn validate(state: &Value, storage: &Value) -> Result<(), String> {
    let state: State = serde_json::from_value(state.clone()).map_err(|e| format!("Invalid state response: {e}"))?;
    let storage: StorageOverview = serde_json::from_value(storage.clone()).map_err(|e| format!("Invalid storage response: {e}"))?;
    // Basic contract invariants. Legacy and future optional configuration fields remain intact.
    if let Some(data) = state.data {
        if data.projects.iter().any(|p| p.id.is_empty() || p.path.is_empty()) { return Err("Invalid project identity".into()); }
    }
    if storage.disks.iter().any(|d| d.free_bytes > d.total_bytes) { return Err("Invalid disk capacity".into()); }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn validates_empty_and_populated_server_snapshots() {
        let storage = json!({"scans":[],"disks":[],"jobs":[],"cleanup":[]});
        assert!(validate(&json!({"revision":0,"data":null,"processes":[]}), &storage).is_ok());
        let state = json!({"revision":1,"data":{"projects":[{"id":"p","path":"/tmp/p","commands":[],"todos":[],"futureField":123}],"editors":[],"projectTemplates":[],"workspaces":[],"settings":{}},"processes":[]});
        assert!(validate(&state,&storage).is_ok());
        let bad = json!({"revision":"bad","data":null,"processes":[]});
        assert!(validate(&bad,&storage).is_err());
        assert!(validate(&state,&json!({"scans":{}})).is_err());
    }
}
