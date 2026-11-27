use serde_json::{Value, json};

#[derive(Clone, Debug)]
pub enum Action {
    Refresh,
    Request { route: &'static str, body: Value },
    Register { path: String, name: String },
    Edit(ConfigEdit),
}

#[derive(Clone, Debug)]
pub enum ConfigEdit {
    Project { id: String, key: &'static str, value: Value },
    RemoveProject { id: String },
    Setting { key: &'static str, value: Value },
    AddCommand { project: String, label: String, command: String },
    RemoveCommand { project: String, id: String },
    AddTodo { project: String, title: String },
    TodoStatus { project: String, id: String, status: String },
}

fn edit_config(state: &Value, edit: ConfigEdit) -> Result<Value, String> {
    let mut data = if state["data"].is_object() {state["data"].clone()} else { default_state() };
    fn project<'a>(data: &'a mut Value, id: &str) -> Result<&'a mut Value,String> {
        data["projects"].as_array_mut().and_then(|p|p.iter_mut().find(|p|p["id"].as_str()==Some(id))).ok_or("Project no longer exists".into())
    }
    match edit {
        ConfigEdit::Project{id,key,value} => { project(&mut data,&id)?[key]=value; },
        ConfigEdit::RemoveProject{id} => { let p=data["projects"].as_array_mut().ok_or("Invalid projects")?; p.retain(|p|p["id"].as_str()!=Some(id.as_str())); if let Some(workspaces)=data["workspaces"].as_array_mut(){for w in workspaces{if let Some(actions)=w["actions"].as_array_mut(){actions.retain(|a|a["projectId"].as_str()!=Some(id.as_str()));}}} },
        ConfigEdit::Setting{key,value} => {data["settings"][key]=value;},
        ConfigEdit::AddCommand{project:id,label,command} => {
            if command.trim().is_empty(){return Err("Command cannot be empty".into());}
            project(&mut data,&id)?["commands"].as_array_mut().ok_or("Invalid commands")?.push(json!({"id":uuid::Uuid::new_v4().to_string(),"label":label,"command":command,"env":{},"trusted":false,"imported":true}));
        },
        ConfigEdit::RemoveCommand{project:id,id:cmd} => {project(&mut data,&id)?["commands"].as_array_mut().ok_or("Invalid commands")?.retain(|c|c["id"].as_str()!=Some(cmd.as_str()));},
        ConfigEdit::AddTodo{project:id,title} => {if title.trim().is_empty(){return Err("Todo title cannot be empty".into());} let todos=project(&mut data,&id)?["todos"].as_array_mut().ok_or("Invalid todos")?; let order=todos.len();todos.push(json!({"id":uuid::Uuid::new_v4().to_string(),"title":title,"description":"","status":"new","priority":"normal","order":order}));},
        ConfigEdit::TodoStatus{project:id,id:todo,status} => {if !matches!(status.as_str(),"new"|"in-progress"|"done"){return Err("Invalid todo status".into());} let t=project(&mut data,&id)?["todos"].as_array_mut().and_then(|t|t.iter_mut().find(|t|t["id"].as_str()==Some(todo.as_str()))).ok_or("Todo no longer exists")?;t["status"]=json!(status);},
    }
    Ok(json!({"revision":state["revision"],"data":data}))
}

#[derive(Debug)]
pub struct Snapshot {
    pub state: Value,
    pub storage: Value,
    pub roots: Value,
    pub session: Value,
    pub result: Value,
    pub parsed_state: crate::models::StateEnvelope,
    pub parsed_storage: crate::models::StorageOverview,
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
    use std::io::{BufRead, BufReader};
    use std::sync::{mpsc, Mutex, OnceLock};
    use std::time::Duration;
    static CLIENT: OnceLock<Client> = OnceLock::new();
    static TOKEN: OnceLock<Mutex<String>> = OnceLock::new();
    static SESSION: OnceLock<Mutex<Value>> = OnceLock::new();
    fn token_cache() -> &'static Mutex<String> { TOKEN.get_or_init(|| Mutex::new(String::new())) }
    fn session_cache() -> &'static Mutex<Value> { SESSION.get_or_init(|| Mutex::new(Value::Null)) }

    pub fn validate_origin(input: &str) -> Result<String, String> {
        let u = reqwest::Url::parse(input).map_err(|e| e.to_string())?;
        let host = u.host_str().unwrap_or("");
        let loopback = host == "127.0.0.1" || host == "localhost";
        if !matches!(u.scheme(), "http" | "https") || !u.username().is_empty() || u.password().is_some() || u.path() != "/" || u.query().is_some() || u.fragment().is_some() {
            return Err("Origin must be http(s)://HOST:PORT with no path, query or credentials".into());
        }
        if !loopback && u.scheme() != "https" {
            return Err("Non-loopback origins require HTTPS".into());
        }
        Ok(u.origin().ascii_serialization())
    }

    fn client() -> Result<Client, String> {
        if let Some(client) = CLIENT.get() { return Ok(client.clone()); }
        let client = Client::builder().timeout(Duration::from_secs(180)).connect_timeout(Duration::from_secs(5)).redirect(reqwest::redirect::Policy::none()).no_proxy().build().map_err(|e|e.to_string())?;
        let _ = CLIENT.set(client.clone());
        Ok(client)
    }
    fn lan_auth() -> Option<String> {
        std::env::var("CODEDECK_LAN_PASSWORD").ok().filter(|p| !p.is_empty()).map(|p| {
            use base64::Engine;
            format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(format!("codedeck:{p}")))
        })
    }

    pub fn subscribe(origin: String) -> Result<mpsc::Receiver<String>, String> {
        let origin = validate_origin(&origin)?;
        let (tx, rx) = mpsc::channel::<String>();
        std::thread::spawn(move || {
            loop {
                let run = (|| -> Result<(), String> {
                    let c = client()?;
                    let mut req = c.get(format!("{origin}/api/v1/session"));
                    if let Some(auth) = lan_auth() { req = req.header(reqwest::header::AUTHORIZATION, auth); }
                    let s: Value = req.send().map_err(|e|e.to_string())?.json().map_err(|e|e.to_string())?;
                    let token = s["token"].as_str().ok_or("Invalid session")?;
                    let mut req = c.get(format!("{origin}/api/v1/events")).header("X-CodeDeck-Token", token);
                    if let Some(auth) = lan_auth() { req = req.header(reqwest::header::AUTHORIZATION, auth); }
                    let resp = req.send().map_err(|e|e.to_string())?;
                    if !resp.status().is_success() { return Err("SSE unavailable".into()); }
                    let mut reader = BufReader::new(resp);
                    let mut line = String::new();
                    let mut event = String::new();
                    loop {
                        line.clear();
                        let n = reader.read_line(&mut line).map_err(|e|e.to_string())?;
                        if n == 0 { return Err("SSE closed".into()); }
                        let l = line.trim_end_matches(['\r','\n']);
                        if l.is_empty() {
                            if !event.is_empty() { let _ = tx.send(event.clone()); event.clear(); }
                        } else if let Some(e) = l.strip_prefix("event: ") { event = e.to_string(); }
                        else if let Some(_d) = l.strip_prefix("data: ") { if event.is_empty() { event = "message".into(); } }
                    }
                })();
                if tx.send("__reconnect__".into()).is_err() { break; }
                if let Err(_e) = run { std::thread::sleep(Duration::from_secs(3)); }
            }
        });
        Ok(rx)
    }

    pub fn execute(origin: String, action: Action) -> Result<Snapshot, String> {
        let origin = validate_origin(&origin)?;
        let c = client()?;
        let do_request = |route: &str, method: reqwest::Method, token: &str, body: Option<&Value>| -> Result<Value,String> {
            let attempts = if method == reqwest::Method::GET { 3 } else { 1 };
            let mut last = String::new();
            for attempt in 0..attempts {
                let mut r = c.request(method.clone(), format!("{origin}/api/v1{route}"));
                if !token.is_empty() { r = r.header("X-CodeDeck-Token", token); }
                if let Some(auth) = lan_auth() { r = r.header(reqwest::header::AUTHORIZATION, auth); }
                if method != reqwest::Method::GET { r = r.header("Origin", &origin); }
                if let Some(b) = body { r = r.json(b); }
                match r.send() {
                    Ok(r) => {
                        let status = r.status();
                        let data: Value = r.json().map_err(|e| e.to_string())?;
                        if status.is_success() { return Ok(data); }
                        let err = format!("{}::{}", status.as_u16(), data["error"].as_str().unwrap_or("API request failed"));
                        if status.as_u16() >= 500 && attempt + 1 < attempts { last = err; std::thread::sleep(Duration::from_millis(250 * (attempt as u64 + 1))); continue; }
                        return Err(err);
                    }
                    Err(e) => { last = e.to_string(); if attempt + 1 < attempts { std::thread::sleep(Duration::from_millis(250 * (attempt as u64 + 1))); continue; } }
                }
            }
            Err(last)
        };
        let fetch_session = || -> Result<(String, Value), String> {
            let s = do_request("/session", reqwest::Method::GET, "", None)?;
            let token = s["token"].as_str().ok_or("Invalid session")?.to_owned();
            if let Ok(mut t) = token_cache().lock() { *t = token.clone(); }
            if let Ok(mut c) = session_cache().lock() { *c = s.clone(); }
            Ok((token, s))
        };
        let (mut token, mut s) = {
            let cached = token_cache().lock().ok().map(|t| t.clone()).unwrap_or_default();
            let cached_session = session_cache().lock().ok().map(|s| s.clone()).unwrap_or(Value::Null);
            if cached.is_empty() || !cached_session.is_object() { fetch_session()? } else { (cached, cached_session) }
        };
        let mut request = |route: &str, method: reqwest::Method, body: Option<Value>| -> Result<Value,String> {
            let b = body.as_ref();
            match do_request(route, method.clone(), &token, b) {
                Ok(v) => Ok(v),
                Err(e) if e.starts_with("403::") => {
                    let (t, ns) = fetch_session().map_err(|e| e.splitn(2,"::").nth(1).unwrap_or(&e).to_owned())?;
                    token = t; s = ns;
                    do_request(route, method, &token, body.as_ref()).map_err(|e| e.splitn(2,"::").nth(1).unwrap_or(&e).to_owned())
                }
                Err(e) => Err(e.splitn(2,"::").nth(1).unwrap_or(&e).to_owned()),
            }
        };
        let mut result = Value::Null;
        match action {
            Action::Refresh => {},
            Action::Request { route, body } => result = request(route, reqwest::Method::POST, Some(body))?,
            Action::Edit(edit) => { let state=request("/state", reqwest::Method::GET, None)?; result=request("/state",reqwest::Method::PUT,Some(edit_config(&state,edit)?))?; },
            Action::Register { path, name } => {
                let state = request("/state", reqwest::Method::GET, None)?;
                result = request("/state", reqwest::Method::PUT, Some(registration(&state,path,name)?))?;
            }
        }
        let state=request("/state",reqwest::Method::GET,None)?;let storage=request("/storage/overview",reqwest::Method::GET,None)?;crate::models::validate(&state,&storage)?;
        let parsed_state=crate::models::parse_state(&state)?; let parsed_storage=crate::models::parse_storage(&storage)?;
        Ok(Snapshot { state, storage,roots:s["roots"].clone(),session:json!({"lan":s["lan"],"tls":s["tls"],"addresses":s["addresses"],"localAddress":s["localAddress"]}),result, parsed_state, parsed_storage })
    }
}
#[cfg(not(target_arch = "wasm32"))]
pub use native::{execute,validate_origin,subscribe};

#[cfg(target_arch = "wasm32")]
pub fn subscribe(origin: String) -> Result<std::sync::mpsc::Receiver<String>, String> {
    use futures::{stream, StreamExt};
    use gloo_net::eventsource::futures::EventSource;
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    wasm_bindgen_futures::spawn_local(async move {
        let origin = origin.trim_end_matches('/').to_string();
        loop {
            let session: Result<Value, String> = async {
                let resp = gloo_net::http::Request::get(&format!("{origin}/api/v1/session")).send().await.map_err(|e|e.to_string())?;
                resp.json().await.map_err(|e|e.to_string())
            }.await;
            let Ok(s) = session else { let _ = tx.send("__reconnect__".into()); gloo_timers::future::TimeoutFuture::new(3000).await; continue; };
            let Some(token) = s["token"].as_str() else { let _ = tx.send("__reconnect__".into()); gloo_timers::future::TimeoutFuture::new(3000).await; continue; };
            let url = format!("{origin}/api/v1/events?token={token}");
            let mut es = match EventSource::new(&url) { Ok(es) => es, Err(_) => { let _ = tx.send("__reconnect__".into()); gloo_timers::future::TimeoutFuture::new(3000).await; continue; } };
            let subs: Result<Vec<_>, _> = ["state","processes","storage","process-output","process-exit"].into_iter().map(|t| es.subscribe(t)).collect();
            let Ok(subs) = subs else { es.close(); let _ = tx.send("__reconnect__".into()); gloo_timers::future::TimeoutFuture::new(3000).await; continue; };
            let mut events = stream::select_all(subs);
            while let Some(msg) = events.next().await {
                match msg {
                    Ok(_) => { if tx.send("event".into()).is_err() { es.close(); return; } },
                    Err(_) => break,
                }
            }
            es.close();
            if tx.send("__reconnect__".into()).is_err() { return; }
            gloo_timers::future::TimeoutFuture::new(3000).await;
        }
    });
    Ok(rx)
}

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
        Action::Edit(edit) => {let state=request("/state","GET",token,None).await?;request("/state","PUT",token,Some(edit_config(&state,edit)?)).await?},
        Action::Register {path,name} => {
            let state = request("/state","GET",token,None).await?;
            request("/state","PUT",token,Some(registration(&state,path,name)?)).await?
        }
    };
    let state=request("/state","GET",token,None).await?;let storage=request("/storage/overview","GET",token,None).await?;crate::models::validate(&state,&storage)?;
    let parsed_state=crate::models::parse_state(&state)?; let parsed_storage=crate::models::parse_storage(&storage)?;
    Ok(Snapshot { state,storage,roots:s["roots"].clone(),session:json!({"lan":s["lan"],"tls":s["tls"],"addresses":s["addresses"],"localAddress":s["localAddress"]}),result, parsed_state, parsed_storage })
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
    #[test] fn edits_preserve_unrecognized_fields_and_revision() {
        let original=json!({"revision":5,"data":{"projects":[{"id":"p","path":"/tmp/p","commands":[],"todos":[],"unknown":true}],"settings":{},"workspaces":[]}});
        let edited=edit_config(&original,ConfigEdit::Project{id:"p".into(),key:"favorite",value:json!(true)}).unwrap();
        assert_eq!(edited["revision"],5);
        assert_eq!(edited["data"]["projects"][0]["unknown"],true);
        assert_eq!(edited["data"]["projects"][0]["favorite"],true);
        assert!(edit_config(&original,ConfigEdit::AddCommand{project:"p".into(),label:"empty".into(),command:" ".into()}).is_err());
    }
    #[cfg(not(target_arch="wasm32"))]
    #[test] fn origin_validation_allows_loopback_and_https_lan() {
        assert!(validate_origin("http://127.0.0.1:8765").is_ok());
        assert!(validate_origin("https://192.168.1.10:8765").is_ok());
        for url in ["http://192.168.1.1:8765", "http://127.0.0.1:8765/api", "http://user@127.0.0.1:8765", "file:///tmp/x"] {assert!(validate_origin(url).is_err());}
    }
}
