//! Typed server contract boundary.
//! Raw JSON remains the source for lossless CAS edits; these types are for read/validation.
use serde::Deserialize;
use serde_json::{Map, Value};

fn default_true() -> bool { true }
fn empty_map() -> Map<String, Value> { Map::new() }
fn empty_vec<T>() -> Vec<T> { Vec::new() }

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct StateEnvelope {
    pub revision: u64,
    pub data: Option<AppData>,
    pub processes: Vec<ProcessRun>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AppData {
    pub projects: Vec<Project>,
    pub editors: Vec<Editor>,
    pub project_templates: Vec<Value>,
    pub workspaces: Vec<Workspace>,
    pub settings: Settings,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub theme: String,
    pub language: String,
    pub terminal_command: String,
    pub default_project_dir: String,
    #[serde(default = "default_true")]
    pub confirm_imported_commands: bool,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Editor {
    pub id: String,
    pub name: String,
    pub command_template: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Project {
    pub id: String,
    pub name: String,
    pub path: String,
    pub description: String,
    pub favorite: bool,
    pub archived: bool,
    pub preferred_editor_id: Option<String>,
    pub commands: Vec<ProjectCommand>,
    pub todos: Vec<ProjectTodo>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ProjectCommand {
    pub id: String,
    pub label: String,
    pub command: String,
    pub working_dir: Option<String>,
    #[serde(default = "empty_map")]
    pub env: Map<String, Value>,
    pub imported: bool,
    pub trusted: bool,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ProjectTodo {
    pub id: String,
    pub title: String,
    pub description: String,
    pub status: String,
    pub priority: String,
    pub order: i64,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Workspace {
    pub id: String,
    pub name: String,
    pub actions: Vec<WorkspaceAction>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct WorkspaceAction {
    pub project_id: String,
    pub command_id: Option<String>,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ProcessRun {
    pub id: String,
    pub project_id: Option<String>,
    pub label: String,
    pub command: String,
    pub status: String,
    pub pid: Option<u32>,
    #[serde(default = "empty_vec")]
    pub logs: Vec<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct StorageOverview {
    pub scans: Vec<StorageScan>,
    pub disks: Vec<Disk>,
    pub jobs: Vec<ScanJob>,
    pub cleanup: Vec<CleanupRun>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct StorageScan {
    pub root: String,
    pub project_id: String,
    pub logical_bytes: u64,
    pub allocated_bytes: u64,
    pub partial: bool,
    #[serde(default = "empty_vec")]
    pub candidates: Vec<CleanupCandidate>,
    #[serde(default = "empty_vec")]
    pub entries: Vec<Value>,
    pub by_category: Option<Map<String, Value>>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CleanupCandidate {
    pub id: String,
    pub path: String,
    pub reclaimable_bytes: u64,
    #[serde(default)]
    pub unsafe_flag: bool,
    #[serde(rename = "unsafe", default)]
    pub unsafe_candidate: bool,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}
impl CleanupCandidate { pub fn is_unsafe(&self) -> bool { self.unsafe_flag || self.unsafe_candidate } }

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Disk {
    pub path: String,
    pub total_bytes: u64,
    pub used_bytes: u64,
    pub free_bytes: u64,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ScanJob {
    pub id: String,
    pub root: String,
    pub status: String,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CleanupRun {
    pub id: String,
    #[serde(default = "empty_vec")]
    pub items: Vec<CleanupItem>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CleanupItem {
    pub path: String,
    pub status: String,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

pub fn parse_state(state: &Value) -> Result<StateEnvelope, String> {
    serde_json::from_value(state.clone()).map_err(|e| format!("Invalid state response: {e}"))
}
pub fn parse_storage(storage: &Value) -> Result<StorageOverview, String> {
    serde_json::from_value(storage.clone()).map_err(|e| format!("Invalid storage response: {e}"))
}
pub fn validate(state: &Value, storage: &Value) -> Result<(), String> {
    let state = parse_state(state)?;
    let storage = parse_storage(storage)?;
    if let Some(data) = &state.data {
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
    #[test]
    fn parses_typed_state_losslessly_for_reads() {
        let state = json!({"revision":2,"data":{"projects":[{"id":"p","name":"P","path":"/p","favorite":true,"archived":false,"commands":[{"id":"c","label":"run","command":"echo hi","env":{}}],"todos":[{"id":"t","title":"T","status":"new","priority":"normal","order":0}]}],"editors":[{"id":"e","name":"Code","commandTemplate":"code {projectPath}","enabled":true}],"projectTemplates":[],"workspaces":[],"settings":{"theme":"dark","language":"en","terminalCommand":"","defaultProjectDir":""}},"processes":[{"id":"r","status":"running","logs":[],"label":"run","command":"echo"}]});
        let parsed = parse_state(&state).unwrap();
        let data = parsed.data.unwrap();
        assert_eq!(data.projects[0].commands[0].label, "run");
        assert_eq!(data.projects[0].todos[0].status, "new");
        assert_eq!(parsed.processes[0].status, "running");
    }
}
