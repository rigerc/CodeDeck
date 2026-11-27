use gpui_kit::{prelude::*, *};
use gpui_kit::component::{ActiveTheme,Disableable,button::{Button,ButtonVariants},label::Label};
use serde_json::{Value,json};
use crate::api::{self,Action,Snapshot,rpc};

#[derive(Clone,Copy,PartialEq,Eq)]
enum Page { Projects, Processes, Storage }
#[derive(Clone,Copy)]
enum Response { Ordinary, Browse, Git, Preview }
#[derive(Clone)]
struct Pending { label: String, action: Action }

pub struct Dashboard {
    origin:String, page:Page, snapshot:Option<Snapshot>, busy:bool, status:String,
    directory:Value, git:Value, plan:Value, pending:Option<Pending>, _task:Option<Task<()>>,
}
fn rows(v:&Value)-> &[Value] { v.as_array().map(Vec::as_slice).unwrap_or(&[]) }
fn s<'a>(v:&'a Value,k:&str)-> &'a str {v[k].as_str().unwrap_or("")}
fn size(v:&Value)->String {let Some(mut n)=v.as_f64() else{return "—".into()}; let mut i=0;let units=["B","KiB","MiB","GiB","TiB"];while n>=1024.0 && i<4 {n/=1024.0;i+=1;}format!("{n:.1} {}",units[i])}
fn column()->Div {div().flex().flex_col().gap_2()}
fn row()->Div {div().flex().flex_row().items_center().gap_2().flex_wrap()}
fn heading(t:impl Into<SharedString>)->impl IntoElement { let text:SharedString=t.into(); div().text_lg().child(Label::new(text.clone()).id(format!("heading-{text}"))) }

impl Dashboard {
    pub fn new(origin:String,cx:&mut Context<Self>)->Self {
        let mut view=Self{origin,page:Page::Projects,snapshot:None,busy:false,status:"Connecting to CodeDeck server…".into(),directory:Value::Null,git:Value::Null,plan:Value::Null,pending:None,_task:None};
        view.request(Action::Refresh,Response::Ordinary,cx);view
    }
    fn request(&mut self, action:Action,response:Response,cx:&mut Context<Self>) {
        if self.busy {return;}
        if matches!(response,Response::Preview){self.plan=Value::Null;} if matches!(response,Response::Git){self.git=Value::Null;} self.busy=true;self.status="Working…".into();self.pending=None;cx.notify();
        let origin=self.origin.clone();
        self._task=Some(cx.spawn(async move |this,cx| {
            #[cfg(not(target_arch="wasm32"))]
            let result=cx.background_spawn(async move {api::execute(origin,action)}).await;
            #[cfg(target_arch="wasm32")]
            let result=api::execute(origin,action).await;
            let _=this.update(cx,|view,cx| {
                view.busy=false;
                match result {
                    Ok(snap)=>{match response {Response::Ordinary=>{},Response::Browse=>view.directory=snap.result["result"].clone(),Response::Git=>view.git=snap.result["result"].clone(),Response::Preview=>view.plan=snap.result.clone()};view.snapshot=Some(snap);view.status="Connected · current snapshot".into();},
                    Err(e)=>view.status=format!("Request failed: {e}. Refresh before retrying a mutation."),
                }
                cx.notify();
            });
        }));
    }
    fn confirm(&mut self,label:String,action:Action,cx:&mut Context<Self>){if !self.busy {self.pending=Some(Pending{label,action});cx.notify();}}
    fn action(&self,id:String,label:String,action:Action,response:Response,cx:&Context<Self>)->Button {
        Button::new(id).label(label).disabled(self.busy).on_click(cx.listener(move |this,_,_,cx|this.request(action.clone(),response.clone(),cx)))
    }
    fn confirmation(&self,id:String,label:String,detail:String,action:Action,cx:&Context<Self>)->Button {
        Button::new(id).label(label).disabled(self.busy).on_click(cx.listener(move|this,_,_,cx|this.confirm(detail.clone(),action.clone(),cx)))
    }
    fn projects(&self,cx:&Context<Self>)->Div {
        let mut content=column().child(heading("Projects"));
        if let Some(snap)=&self.snapshot {
            for (i,p) in rows(&snap.state["data"]["projects"]).iter().enumerate() {
                let path=s(p,"path").to_owned();let name=s(p,"name").to_owned();
                let mut card=column().id(format!("project-card-{i}")).p_3().border_1().border_color(cx.theme().border).rounded_md().child(heading(name.clone())).child(Label::new(path.clone())).child(row()
                    .child(self.action(format!("git-{i}"),"Git status".into(),rpc("git_status",json!({"projectPath":path})),Response::Git,cx))
                    .child(self.action(format!("folder-{i}"),"Open host folder".into(),rpc("open_target",json!({"target":path})),Response::Ordinary,cx))
                    .child(self.action(format!("scan-{i}"),"Scan size".into(),Action::Request{route:"/storage/scan",body:json!({"root":path})},Response::Ordinary,cx)));
                for (j,command) in rows(&p["commands"]).iter().enumerate() {
                    let cmd=s(command,"command");if cmd.is_empty(){continue;}
                    let label=s(command,"label");
                    let action=rpc("start_process",json!({"runId":uuid::Uuid::new_v4().to_string(),"projectPath":path,"command":cmd,"commandId":command["id"],"label":label,"workingDir":command["workingDir"],"env":command["env"],"confirmTrusted":true}));
                    card=card.child(self.confirmation(format!("run-{i}-{j}"),format!("Run {label}"),format!("Execute on host in {path}: {cmd}"),action,cx));
                }
                content=content.child(card);
            }
            if rows(&snap.state["data"]["projects"]).is_empty(){content=content.child(Label::new("No registered projects. Browse an allowed root below."));}
            content=content.child(heading("Register existing project"));
            for (i,root) in rows(&snap.roots).iter().filter_map(Value::as_str).enumerate() {
                content=content.child(self.action(format!("browse-{i}"),root.to_owned(),rpc("list_directories",json!({"path":root})),Response::Browse,cx));
            }
        }
        if self.directory.is_object(){
            let path=s(&self.directory,"path").to_owned();let name=path.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or("Project").to_owned();
            content=content.child(Label::new(format!("Host folder: {path}"))).child(self.confirmation("register".into(),"Register selected folder".into(),format!("Register {path}"),Action::Register{path,name},cx));
            if let Some(parent)=self.directory["parent"].as_str(){content=content.child(self.action("parent".into(),"Parent folder".into(),rpc("list_directories",json!({"path":parent})),Response::Browse,cx));}
            for (i,d) in rows(&self.directory["dirs"]).iter().enumerate(){content=content.child(self.action(format!("directory-{i}"),s(d,"name").into(),rpc("list_directories",json!({"path":d["path"]})),Response::Browse,cx));}
        }
        if self.git.is_object(){
            content=content.child(heading(format!("Git status · {}",s(&self.git,"branch"))));
            for (i,f) in rows(&self.git["files"]).iter().take(200).enumerate(){content=content.child(Label::new(format!("{} {}  {}",s(f,"indexStatus"),s(f,"workTreeStatus"),s(f,"path"))).id(format!("git-file-{i}")));}
        }
        content
    }
    fn processes(&self,cx:&Context<Self>)->Div {
        let mut content=column().child(heading("Processes"));
        if let Some(snap)=&self.snapshot{for(i,p) in rows(&snap.state["processes"]).iter().enumerate(){
            let mut card=column().id(format!("process-card-{i}")).border_1().border_color(cx.theme().border).rounded_md().p_3().child(heading(format!("{} · {}",s(p,"label"),s(p,"status"))));
            if matches!(s(p,"status"),"running"|"starting") && p["pid"].is_number(){card=card.child(self.confirmation(format!("stop-{i}"),"Stop".into(),format!("Stop managed process {}",s(p,"label")),rpc("stop_process",json!({"pid":p["pid"]})),cx));}
            for (j,line) in rows(&p["logs"]).iter().rev().take(100).rev().enumerate(){if let Some(line)=line.as_str(){card=card.child(Label::new(line.to_owned()).id(format!("log-{j}")));}}
            content=content.child(card);
        }}content
    }
    fn storage(&self,cx:&Context<Self>)->Div {
        let mut content=column().child(heading("Storage · host filesystem"));
        let Some(snap)=&self.snapshot else{return content};
        for (i,disk) in rows(&snap.storage["disks"]).iter().enumerate(){content=content.child(column().id(format!("disk-{i}")).p_3().border_1().border_color(cx.theme().border).rounded_md().child(heading(s(disk,"path").to_owned())).child(Label::new(format!("{} available · {} used · {} total",size(&disk["freeBytes"]),size(&disk["usedBytes"]),size(&disk["totalBytes"])))));}
        for (i,p) in rows(&snap.state["data"]["projects"]).iter().enumerate(){
            let mut card=column().id(format!("storage-card-{i}")).p_3().border_1().border_color(cx.theme().border).rounded_md().child(heading(s(p,"name").to_owned())).child(self.action(format!("storage-scan-{i}"),"Scan project".into(),Action::Request{route:"/storage/scan",body:json!({"root":p["path"]})},Response::Ordinary,cx));
            if let Some(scan)=rows(&snap.storage["scans"]).iter().find(|scan|scan["projectId"]==p["id"]){
                card=card.child(Label::new(format!("{} logical · {} allocated · {}",size(&scan["logicalBytes"]),size(&scan["allocatedBytes"]),if scan["partial"].as_bool()==Some(true){"Partial scan"}else{"Snapshot"})));
                if let Some(categories)=scan["byCategory"].as_object(){for (cat,stats) in categories {card=card.child(Label::new(format!("{cat}: {}",size(&stats["logicalBytes"]))).id(format!("category-{cat}")));}}
                for (j,c) in rows(&scan["candidates"]).iter().take(100).enumerate(){card=card.child(row().id(format!("candidate-{j}")).child(Label::new(format!("{} · {}",s(c,"path"),size(&c["reclaimableBytes"])))).child(self.action(format!("preview-{i}-{j}"),"Review cleanup".into(),Action::Request{route:"/storage/preview",body:json!({"items":[{"root":scan["root"],"id":c["id"]}]})},Response::Preview,cx)));}
                card=card.child(Label::new("Largest directory/file entries (overlapping; not additive)"));
                for (j,e) in rows(&scan["entries"]).iter().take(30).enumerate(){card=card.child(Label::new(format!("{} · {}",s(e,"path"),size(&e["logicalBytes"]))).id(format!("entry-{j}")));}
            }
            content=content.child(card);
        }
        for (i,j) in rows(&snap.storage["jobs"]).iter().enumerate().rev().take(20){let mut r=row().id(format!("scan-job-{i}")).child(Label::new(format!("{} · {}",s(j,"root"),s(j,"status"))));if matches!(s(j,"status"),"queued"|"running"){r=r.child(self.action(format!("cancel-{i}"),"Cancel scan".into(),Action::Request{route:"/storage/cancel",body:json!({"id":j["id"]})},Response::Ordinary,cx));}content=content.child(r);}
        if self.plan.is_object(){
            let mut review=column().border_1().border_color(cx.theme().border).rounded_md().p_3().child(heading("Validated cleanup preview"));
            let eligible=rows(&self.plan["items"]).iter().any(|i|i["eligible"].as_bool()==Some(true));
            for (j,i) in rows(&self.plan["items"]).iter().enumerate(){review=review.child(Label::new(format!("{} / {} · {} · {}",s(i,"root"),s(i,"path"),size(&i["reclaimableBytes"]),if i["eligible"].as_bool()==Some(true){"Eligible"}else{s(i,"reason")})).id(format!("plan-item-{j}")));}
            if eligible{review=review.child(self.confirmation("quarantine".into(),"Quarantine reviewed candidate".into(),"Move only server-validated artifacts to reversible quarantine. Reinstall/rebuild may be needed; disk space is not immediately freed.".into(),Action::Request{route:"/storage/execute",body:json!({"planId":self.plan["id"],"confirm":"QUARANTINE"})},cx));}
            content=content.child(review);
        }
        content=content.child(heading("Cleanup journal"));
        for (i,run) in rows(&snap.storage["cleanup"]).iter().enumerate(){for (j,item) in rows(&run["items"]).iter().enumerate(){let mut r=row().id(format!("journal-{i}-{j}")).child(Label::new(format!("{} · {}",s(item,"path"),s(item,"status"))));if s(item,"status")=="quarantined"{r=r.child(self.confirmation(format!("restore-{i}-{j}"),"Restore".into(),format!("Restore {} to its original location?",s(item,"path")),Action::Request{route:"/storage/restore",body:json!({"id":run["id"],"index":j,"confirm":"RESTORE"})},cx));}content=content.child(r);}}
        content.child(Label::new("Permanent purge and multi-item cleanup remain available in the compatibility interface."))
    }
}
impl Render for Dashboard {
    fn render(&mut self,_:&mut Window,cx:&mut Context<Self>)->impl IntoElement {
        let mut nav=row();for (page,label) in [(Page::Projects,"Projects"),(Page::Processes,"Processes"),(Page::Storage,"Storage")]{let selected=self.page==page;let b=Button::new(label).label(label).on_click(cx.listener(move|this,_,_,cx|{this.page=page;this.pending=None;cx.notify();}));nav=nav.child(if selected{b.primary()}else{b});}
        nav=nav.child(self.action("refresh".into(),"Refresh".into(),Action::Refresh,Response::Ordinary,cx));
        let mut body=column().size_full().p_4().bg(cx.theme().background).text_color(cx.theme().foreground).child(heading("CodeDeck · GPUI preview")).child(nav).child(Label::new(self.status.clone()));
        if let Some(p)=self.pending.clone(){let action=p.action.clone();body=body.child(column().border_1().border_color(cx.theme().border).rounded_md().p_3().child(Label::new(p.label)).child(row().child(Button::new("confirm-action").primary().label("Confirm action").on_click(cx.listener(move|this,_,_,cx|{this.plan=Value::Null;this.request(action.clone(),Response::Ordinary,cx);}))).child(Button::new("cancel-action").label("Cancel").on_click(cx.listener(|this,_,_,cx|{this.pending=None;cx.notify();})))));}
        let page=match self.page{Page::Projects=>self.projects(cx),Page::Processes=>self.processes(cx),Page::Storage=>self.storage(cx)};
        body.child(div().id("page-scroll").flex_1().min_h_0().overflow_y_scroll().child(page))
    }
}
