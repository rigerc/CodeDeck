mod projects;
mod processes;
mod storage;
mod settings;
mod workspaces;

use gpui_kit::{prelude::*, *};
use gpui_kit::component::{ActiveTheme,Disableable,button::{Button,ButtonVariants},label::Label};
use serde_json::{Value,json};
use std::collections::BTreeSet;
use std::time::Duration;
use gpui_kit::component::input::{Input,InputState,InputEvent};
use crate::api::{self,Action,ConfigEdit,Snapshot,rpc};

#[derive(Clone,Copy,PartialEq,Eq)]
enum Page { Projects, Processes, Storage, Settings, Workspaces }
#[derive(Clone,Copy)]
enum Response { Ordinary, Browse, Git, Preview, BulkScan, Detail, Discovery, Workspace }
#[derive(Clone)]
struct Pending { label: String, action: Action, response: Response }

pub struct Dashboard {
    origin:String, page:Page, snapshot:Option<Snapshot>, busy:bool, status:String,
    directory:Value, git:Value, detail:Value, plan:Value, pending:Option<Pending>, _task:Option<Task<()>>,
    selected:BTreeSet<(String,String)>, _poll:Option<Task<()>>, search:Entity<InputState>, entry:Entity<InputState>, git_project:String, discovered:Value, _inputs:Vec<Subscription>,
}
fn rows(v:&Value)-> &[Value] { v.as_array().map(Vec::as_slice).unwrap_or(&[]) }
fn s<'a>(v:&'a Value,k:&str)-> &'a str {v[k].as_str().unwrap_or("")}
fn size(v:&Value)->String {let Some(mut n)=v.as_f64() else{return "—".into()}; let mut i=0;let units=["B","KiB","MiB","GiB","TiB"];while n>=1024.0 && i<4 {n/=1024.0;i+=1;}format!("{n:.1} {}",units[i])}
fn column()->Div {div().flex().flex_col().gap_2()}
fn row()->Div {div().flex().flex_row().items_center().gap_2().flex_wrap()}
fn heading(t:impl Into<SharedString>)->impl IntoElement { let text:SharedString=t.into(); div().text_lg().child(Label::new(text.clone()).id(format!("heading-{text}"))) }

impl Dashboard {
    pub fn new(origin:String,window:&mut Window,cx:&mut Context<Self>)->Self {
        let mut view=Self{origin:origin.clone(),page:Page::Projects,snapshot:None,busy:false,status:"Connecting to CodeDeck server…".into(),directory:Value::Null,git:Value::Null,detail:Value::Null,plan:Value::Null,pending:None,_task:None,selected:BTreeSet::new(),_poll:None,search:cx.new(|cx|InputState::new(window,cx).placeholder("Search projects")),entry:cx.new(|cx|InputState::new(window,cx).placeholder("Command, todo, branch or commit message")),git_project:String::new(),discovered:Value::Null,_inputs:Vec::new()};
        view._inputs.push(cx.subscribe_in(&view.search,window,|_,_,event,_,cx|{if matches!(event,InputEvent::Change){cx.notify();}}));
        view._inputs.push(cx.subscribe_in(&view.entry,window,|_,_,event,_,cx|{if matches!(event,InputEvent::Change){cx.notify();}}));
        view.request(Action::Refresh,Response::Ordinary,cx);
        let executor=cx.background_executor().clone();
        let sse = api::subscribe(origin.clone()).ok();
        view._poll=Some(cx.spawn(async move |this,cx| {
            let mut ticks: u32 = 0;
            loop {
                executor.timer(Duration::from_secs(2)).await;
                ticks = ticks.wrapping_add(1);
                let mut should_refresh = sse.is_none();
                if let Some(rx) = &sse { while rx.try_recv().is_ok() { should_refresh = true; } }
                if ticks % 15 == 0 { should_refresh = true; } // 30s heartbeat fallback
                if should_refresh {
                    if this.update(cx,|v,cx| {if !v.busy && v.pending.is_none(){v.request(Action::Refresh,Response::Ordinary,cx);}}).is_err(){break;}
                } else if this.update(cx,|_,_|{}).is_err() { break; }
            }
        }));view
    }
    fn request(&mut self, action:Action,response:Response,cx:&mut Context<Self>) {
        if self.busy {return;}
        if matches!(response,Response::Preview){self.plan=Value::Null;} if matches!(response,Response::Git){self.git=Value::Null;} self.busy=true;if !matches!(&action,Action::Refresh){self.status="Working…".into();}self.pending=None;cx.notify();
        let origin=self.origin.clone();
        let refresh=matches!(&action,Action::Refresh);
        if matches!(&action,Action::Request{route:"/storage/execute",..}) {self.selected.clear();self.plan=Value::Null;}
        self._task=Some(cx.spawn(async move |this,cx| {
            #[cfg(not(target_arch="wasm32"))]
            let result=cx.background_spawn(async move {api::execute(origin,action)}).await;
            #[cfg(target_arch="wasm32")]
            let result=api::execute(origin,action).await;
            let _=this.update(cx,|view,cx| {
                view.busy=false;
                match result {
                    Ok(snap)=>{match response {Response::Ordinary=>{},Response::Browse=>view.directory=snap.result["result"].clone(),Response::Git=>view.git=snap.result["result"].clone(),Response::Preview=>view.plan=snap.result.clone(),Response::Detail=>view.detail=snap.result["result"].clone(),Response::BulkScan=>{},Response::Discovery=>view.discovered=snap.result["result"].clone(),Response::Workspace=>view.detail=snap.result.clone()};let msg=if matches!(response,Response::BulkScan){let results=rows(&snap.result["results"]);format!("{} scan requests queued; {} failed",results.iter().filter(|x|x["job"].is_object()).count(),results.iter().filter(|x|x["error"].is_string()).count())}else if refresh && !view.status.starts_with("Connecting") && !view.status.starts_with("Connection failed"){view.status.clone()}else{"Connected · current snapshot".into()};let valid: BTreeSet<(String,String)>=rows(&snap.storage["scans"]).iter().filter(|scan|scan["partial"].as_bool()!=Some(true)).flat_map(|scan|rows(&scan["candidates"]).iter().filter(|c|c["unsafe"].as_bool()!=Some(true)).map(move|c|(s(scan,"root").to_owned(),s(c,"id").to_owned()))).collect();let old=view.selected.len();view.selected.retain(|key|valid.contains(key));if old!=view.selected.len(){view.plan=Value::Null;}view.snapshot=Some(snap);view.apply_theme(cx);view.status=msg;},
                    Err(e)=>view.status=if refresh{format!("Connection failed: {e}")}else{format!("Request failed: {e}. Refresh before retrying a mutation.")},
                }
                cx.notify();
            });
        }));
    }
    fn confirm(&mut self,label:String,action:Action,response:Response,cx:&mut Context<Self>){if !self.busy {self.pending=Some(Pending{label,action,response});cx.notify();}}
    fn action(&self,id:String,label:String,action:Action,response:Response,cx:&Context<Self>)->Button {
        Button::new(id).label(label).disabled(self.busy).on_click(cx.listener(move |this,_,_,cx|this.request(action.clone(),response.clone(),cx)))
    }
    fn confirmation(&self,id:String,label:String,detail:String,action:Action,cx:&Context<Self>)->Button {
        Button::new(id).label(label).disabled(self.busy).on_click(cx.listener(move|this,_,_,cx|this.confirm(detail.clone(),action.clone(),Response::Ordinary,cx)))
    }
    fn lang(&self)->&str { self.snapshot.as_ref().and_then(|s|s.parsed_state.data.as_ref()).map(|d|d.settings.language.as_str()).unwrap_or("en") }
    fn t(&self,key:&str)->String {
        let de = self.lang()=="de";
        let s = match key {
            "settings_title" => if de {"Einstellungen & LAN-Zugriff"} else {"Settings & LAN access"},
            "local_endpoint" => if de {"Lokaler Endpunkt"} else {"Local endpoint"},
            "enabled" => if de {"aktiviert"} else {"enabled"},
            "disabled" => if de {"deaktiviert"} else {"disabled"},
            "lan_warning" => if de {"LAN-Modus erfordert Server-Startoptionen und Zugangsdaten. Nicht ins Internet freigeben. HTTPS bevorzugen."} else {"LAN mode requires server startup options and credentials. Do not expose to the internet. Prefer HTTPS."},
            "settings_saved_note" => if de {"Theme- und Spracheinstellungen werden in den gemeinsamen Einstellungen gespeichert."} else {"Theme and language preferences are saved to shared settings."},
            "projects" => if de {"Projekte"} else {"Projects"},
            "processes" => if de {"Prozesse"} else {"Processes"},
            "storage" => if de {"Speicher"} else {"Storage"},
            "settings" => if de {"Einstellungen"} else {"Settings"},
            "workspaces" => if de {"Startsets"} else {"Launch sets"},
            "refresh" => if de {"Aktualisieren"} else {"Refresh"},
            _ => key,
        };
        s.to_string()
    }
    fn apply_theme(&self,cx:&mut Context<Self>) {
        use gpui_kit::component::theme::{Theme, ThemeMode};
        let pref = self.snapshot.as_ref().and_then(|s|s.parsed_state.data.as_ref()).map(|d|d.settings.theme.as_str()).unwrap_or("dark");
        let mode = match pref {
            "light" => ThemeMode::Light,
            "system" => {
                // Best-effort: default to dark on Linux/unknown; proper platform detection can be added later.
                if std::env::var("GTK_THEME").map(|v| v.to_lowercase().contains("light")).unwrap_or(false) { ThemeMode::Light } else { ThemeMode::Dark }
            }
            _ => ThemeMode::Dark,
        };
        if cx.has_global::<Theme>() {
            let current = cx.global::<Theme>().mode;
            if current != mode { Theme::change(mode, None, cx); }
        } else {
            Theme::change(mode, None, cx);
        }
    }
    fn confirm_response(&self,id:String,label:String,detail:String,action:Action,response:Response,cx:&Context<Self>)->Button {
        Button::new(id).label(label).disabled(self.busy).on_click(cx.listener(move|this,_,_,cx|this.confirm(detail.clone(),action.clone(),response,cx)))
    }

}
impl Render for Dashboard {
    fn render(&mut self,_:&mut Window,cx:&mut Context<Self>)->impl IntoElement {
        let mut nav=row();for (page,key) in [(Page::Projects,"projects"),(Page::Processes,"processes"),(Page::Storage,"storage"),(Page::Workspaces,"workspaces"),(Page::Settings,"settings")]{let label=self.t(key);let selected=self.page==page;let b=Button::new(key).label(label).on_click(cx.listener(move|this,_,_,cx|{this.page=page;this.pending=None;cx.notify();}));nav=nav.child(if selected{b.primary()}else{b});}
        nav=nav.child(self.action("refresh".into(),self.t("refresh"),Action::Refresh,Response::Ordinary,cx));
        let mut body=column().size_full().p_4().bg(cx.theme().background).text_color(cx.theme().foreground).child(heading("CodeDeck · GPUI")).child(nav).child(Label::new(self.status.clone()));
        if let Some(p)=self.pending.clone(){let action=p.action.clone();let response=p.response;body=body.child(column().border_1().border_color(cx.theme().border).rounded_md().p_3().child(Label::new(p.label)).child(row().child(Button::new("confirm-action").primary().label("Confirm action").disabled(self.busy).on_click(cx.listener(move|this,_,_,cx|{this.request(action.clone(),response,cx);}))).child(Button::new("cancel-action").label("Cancel").on_click(cx.listener(|this,_,_,cx|{this.pending=None;cx.notify();})))));}
        let page=match self.page{Page::Projects=>self.projects(cx),Page::Processes=>self.processes(cx),Page::Storage=>self.storage(cx),Page::Settings=>self.settings(cx),Page::Workspaces=>self.workspaces(cx)};
        body.child(div().id("page-scroll").flex_1().min_h_0().overflow_y_scroll().child(page))
    }
}
