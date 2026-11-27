use serde_json::{Value, json};

#[derive(Clone, Debug)]
pub enum Action {
    Refresh,
    Request { route: &'static str, body: Value },
    Register { path: String, name: String },
}

#[derive(Debug)]
pub struct Snapshot {
    pub state: Value,
    pub storage: Value,
    pub roots: Value,
    pub result: Value,
}

pub fn rpc(command: &str, args: Value) -> Action {
    Action::Request { route: "/rpc", body: json!({"command":command,"args":args}) }
}

fn default_state() -> Value {
    json!({"version":"1","projects":[],"editors":[],"projectTemplates":[],"workspaces":[],"settings":{"theme":"dark","language":"en","terminalCommand":"","defaultProjectDir":"","onboardingComplete":true,"confirmImportedCommands":true,"checkForUpdatesOnStartup":true,"ideDetectionComplete":false,"notifyOnCommandCompletion":true}})
}

fn registration(state: &Value, path: String, name: String) -> Result<Value, String> {
    let mut data = if state["data"].is_object() {state["data"].clone()} else { default_state() };
    let projects = data["projects"].as_array_mut().ok_or("Invalid project configuration")?;
    if projects.iter().any(|p| p["path"].as_str() == Some(path.as_str())) { return Err("Project already registered".into()); }
    projects.push(json!({"id":uuid::Uuid::new_v4().to_string(),"name":name,"path":path,"description":"","favorite":false,"archived":false,"commands":[],"todos":[]}));
    Ok(json!({"revision":state["revision"],"data":data}))
}

#[cfg(not(target_arch = "wasm32"))]
mod native {
    use super::*;
    use reqwest::blocking::Client;
    use std::time::Duration;

    pub fn validate_origin(input: &str) -> Result<String, String> {
        let u = reqwest::Url::parse(input).map_err(|e| e.to_string())?;
        if !matches!(u.scheme(), "http" | "https") || u.host_str() != Some("127.0.0.1") || !u.username().is_empty() || u.password().is_some() || u.path() != "/" || u.query().is_some() || u.fragment().is_some() {
            return Err("Native client requires an http(s)://127.0.0.1:PORT origin".into());
        }
        Ok(u.origin().ascii_serialization())
    }

    pub fn execute(origin: String, action: Action) -> Result<Snapshot, String> {
        let origin = validate_origin(&origin)?;
        let c = Client::builder().timeout(Duration::from_secs(180)).connect_timeout(Duration::from_secs(5)).redirect(reqwest::redirect::Policy::none()).no_proxy().build().map_err(|e| e.to_string())?;
        let request = |route: &str, method: reqwest::Method, token: &str, body: Option<Value>| -> Result<Value,String> {
            let mut r = c.request(method.clone(), format!("{origin}/api/v1{route}"));
            if !token.is_empty() { r = r.header("X-CodeDeck-Token", token); }
            if method != reqwest::Method::GET { r = r.header("Origin", &origin); }
            if let Some(b) = body { r = r.json(&b); }
            let r = r.send().map_err(|e| e.to_string())?;
            let status = r.status();
            let data: Value = r.json().map_err(|e| e.to_string())?;
            if !status.is_success() { return Err(data["error"].as_str().unwrap_or("API request failed").to_owned()); }
            Ok(data)
        };
        let s = request("/session", reqwest::Method::GET, "", None)?;
        let token = s["token"].as_str().ok_or("Invalid session")?;
        let mut result = Value::Null;
        match action {
            Action::Refresh => {},
            Action::Request { route, body } => result = request(route, reqwest::Method::POST, token, Some(body))?,
            Action::Register { path, name } => {
                let state = request("/state", reqwest::Method::GET, token, None)?;
                result = request("/state", reqwest::Method::PUT, token, Some(registration(&state,path,name)?))?;
            }
        }
        Ok(Snapshot { state:request("/state",reqwest::Method::GET,token,None)?, storage:request("/storage/overview",reqwest::Method::GET,token,None)?,roots:s["roots"].clone(),result })
    }
}
#[cfg(not(target_arch = "wasm32"))]
pub use native::{execute,validate_origin};

#[cfg(target_arch = "wasm32")]
pub async fn execute(_origin: String, action: Action) -> Result<Snapshot, String> {
    use gloo_net::http::Request;
    async fn request(route: &str, method: &str, token: &str, body: Option<Value>) -> Result<Value,String> {
        let url = format!("/api/v1{route}");
        let mut r = match method { "POST" => Request::post(&url), "PUT" => Request::put(&url), _ => Request::get(&url) };
        if !token.is_empty() { r = r.header("X-CodeDeck-Token", token); }
        let response = if let Some(b) = body { r.json(&b).map_err(|e| e.to_string())?.send().await } else {r.send().await}.map_err(|e|e.to_string())?;
        let ok = response.ok();
        let data:Value = response.json().await.map_err(|e|e.to_string())?;
        if !ok {return Err(data["error"].as_str().unwrap_or("API request failed").to_owned());}
        Ok(data)
    }
    let s = request("/session","GET","",None).await?;
    let token = s["token"].as_str().ok_or("Invalid session")?;
    let result = match action {
        Action::Refresh => Value::Null,
        Action::Request {route,body} => request(route,"POST",token,Some(body)).await?,
        Action::Register {path,name} => {
            let state = request("/state","GET",token,None).await?;
            request("/state","PUT",token,Some(registration(&state,path,name)?)).await?
        }
    };
    Ok(Snapshot { state:request("/state","GET",token,None).await?,storage:request("/storage/overview","GET",token,None).await?,roots:s["roots"].clone(),result })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn registration_preserves_revision_and_state() {
        let original = json!({"revision":4,"data":null});
        let next = registration(&original,"/tmp/project".into(),"Project".into()).unwrap();
        assert_eq!(next["revision"],4);
        assert_eq!(next["data"]["projects"][0]["path"],"/tmp/project");
        assert!(registration(&next,"/tmp/project".into(),"Duplicate".into()).is_err());
    }
    #[cfg(not(target_arch="wasm32"))]
    #[test] fn native_origin_is_loopback_only() {
        assert!(validate_origin("http://127.0.0.1:8765").is_ok());
        for url in ["http://192.168.1.1:8765", "http://127.0.0.1:8765/api", "http://user@127.0.0.1:8765", "file:///tmp/x"] {assert!(validate_origin(url).is_err());}
    }
}
