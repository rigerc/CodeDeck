use super::*;

impl Dashboard {
    pub(super) fn projects(&self,cx:&Context<Self>)->Div {
        let mut content=column().child(heading(self.t("projects"))).child(Input::new(&self.search)).child(Input::new(&self.entry)).child(Label::new("Use the action text above to add a command or todo, or enter a Git branch/commit message."));
        let query=self.search.read(cx).value().to_string().to_lowercase();
        let input=self.entry.read(cx).value().to_string();
        if let Some(snap)=&self.snapshot {
            let data=snap.parsed_state.data.as_ref();
            let projects=data.map(|d|d.projects.as_slice()).unwrap_or(&[]);
            let editors=data.map(|d|d.editors.as_slice()).unwrap_or(&[]);
            let settings=data.map(|d|&d.settings);
            for (i,p) in projects.iter().enumerate() {
                if !query.is_empty() && !format!("{} {}",p.name,p.path).to_lowercase().contains(&query){continue;}
                let mut card=column().id(format!("project-card-{i}")).p_3().border_1().border_color(cx.theme().border).rounded_md().child(heading(p.name.clone())).child(Label::new(p.path.clone())).child(row()
                    .child(Button::new(format!("git-{i}")).label("Git status").disabled(self.busy).on_click(cx.listener({let path=p.path.clone();move|this,_,_,cx|{this.git_project=path.clone();this.request(rpc("git_status",json!({"projectPath":path})),Response::Git,cx)}})))
                    .child(self.action(format!("folder-{i}"),"Open host folder".into(),rpc("open_target",json!({"target":p.path})),Response::Ordinary,cx))
                    .child(self.action(format!("scan-{i}"),"Scan size".into(),Action::Request{route:"/storage/scan",body:json!({"root":p.path})},Response::Ordinary,cx)));
                card=card.child(row().child(self.action(format!("favorite-{i}"),if p.favorite{"Unfavorite".into()}else{"Favorite".into()},Action::Edit(ConfigEdit::Project{id:p.id.clone(),key:"favorite",value:json!(!p.favorite)}),Response::Ordinary,cx)).child(self.action(format!("archive-{i}"),if p.archived{"Unarchive".into()}else{"Archive".into()},Action::Edit(ConfigEdit::Project{id:p.id.clone(),key:"archived",value:json!(!p.archived)}),Response::Ordinary,cx)).child(self.confirmation(format!("remove-{i}"),"Remove registration".into(),format!("Remove {} from CodeDeck only? No files will be deleted.",p.name),Action::Edit(ConfigEdit::RemoveProject{id:p.id.clone()}),cx)).child(self.action(format!("inspect-{i}"),"Inspect".into(),rpc("inspect_project",json!({"path":p.path})),Response::Detail,cx)).child(self.confirmation(format!("terminal-{i}"),"Terminal".into(),format!("Open terminal on host in {}?",p.path),rpc("open_terminal",json!({"projectPath":p.path,"terminalCommand":settings.map(|s|s.terminal_command.as_str()).unwrap_or("")})),cx)));
                if let Some(scan)=snap.parsed_storage.scans.iter().find(|scan|scan.project_id==p.id){card=card.child(Label::new(format!("Storage: {} logical · {} allocated{}",size(&json!(scan.logical_bytes)),size(&json!(scan.allocated_bytes)),if scan.partial{" · incomplete"}else{""}))).child(Button::new(format!("storage-link-{i}")).label("Storage details").on_click(cx.listener(|this,_,_,cx|{this.page=Page::Storage;cx.notify();})));}
                if !input.trim().is_empty(){card=card.child(row().child(self.action(format!("add-command-{i}"),"Save text as command".into(),Action::Edit(ConfigEdit::AddCommand{project:p.id.clone(),label:input.clone(),command:input.clone()}),Response::Ordinary,cx)).child(self.action(format!("add-todo-{i}"),"Add todo".into(),Action::Edit(ConfigEdit::AddTodo{project:p.id.clone(),title:input.clone()}),Response::Ordinary,cx)));}
                for (j,todo) in p.todos.iter().enumerate(){let next=match todo.status.as_str(){"new"=>"in-progress","in-progress"=>"done",_=>"new"};card=card.child(row().id(format!("todo-{j}")).child(Label::new(format!("{} · {}",todo.title,todo.status))).child(self.action(format!("todo-status-{i}-{j}"),format!("Set {next}"),Action::Edit(ConfigEdit::TodoStatus{project:p.id.clone(),id:todo.id.clone(),status:next.into()}),Response::Ordinary,cx)));}
                let editor=editors.iter().find(|e|p.preferred_editor_id.as_ref()==Some(&e.id)&&e.enabled).or_else(||editors.iter().find(|e|e.enabled));
                if let Some(editor)=editor{if editor.command_template.contains("{projectPath}"){card=card.child(self.confirmation(format!("editor-{i}"),format!("Open {}",editor.name),format!("Launch editor on host for {}?",p.path),rpc("launch_template",json!({"projectPath":p.path,"projectName":p.name,"commandTemplate":editor.command_template})),cx));}}
                for (j,command) in p.commands.iter().enumerate() {
                    if command.command.is_empty(){continue;}
                    let action=rpc("start_process",json!({"runId":uuid::Uuid::new_v4().to_string(),"projectPath":p.path,"command":command.command,"commandId":command.id,"label":command.label,"workingDir":command.working_dir,"env":command.env,"confirmTrusted":true}));
                    card=card.child(row().child(self.confirmation(format!("run-{i}-{j}"),format!("Run {}",command.label),format!("Execute on host in {}: {}",p.path,command.command),action,cx)).child(self.confirmation(format!("remove-command-{i}-{j}"),"Remove command".into(),format!("Remove saved command {}?",command.label),Action::Edit(ConfigEdit::RemoveCommand{project:p.id.clone(),id:command.id.clone()}),cx)));
                }
                content=content.child(card);
            }
            if projects.is_empty(){content=content.child(Label::new("No registered projects. Browse an allowed root below."));}
            content=content.child(heading("Register existing project"));
            for (i,root) in snap.roots.as_array().map(|a|a.as_slice()).unwrap_or(&[]).iter().filter_map(Value::as_str).enumerate() {
                content=content.child(self.action(format!("browse-{i}"),root.to_owned(),rpc("list_directories",json!({"path":root})),Response::Browse,cx));
            }
        }
        if self.directory.is_object(){
            let path=s(&self.directory,"path").to_owned();let name=path.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or("Project").to_owned();
            content=content.child(Label::new(format!("Host folder: {path}"))).child(self.confirmation("register".into(),"Register selected folder".into(),format!("Register {path}"),Action::Register{path:path.clone(),name},cx));
            content=content.child(self.action("discover".into(),"Discover projects in this folder".into(),rpc("scan_projects",json!({"path":path})),Response::Discovery,cx));
            if !input.trim().is_empty(){
                content=content.child(Label::new("Use action text above as the project name or repository URL. Creation is performed on the host; browse and register the resulting folder."));
                content=content.child(self.confirm_response("clone-project".into(),"Clone repository".into(),format!("Clone {input} into {path}?"),rpc("clone_repository",json!({"parentPath":path,"repositoryUrl":input})),Response::Detail,cx));
                for template in ["empty","node","node-typescript","react-vite","rust","python","spring-boot"] {content=content.child(self.confirm_response(format!("create-{template}"),format!("Create {template}"),format!("Create {input} from {template} in {path}?"),rpc("create_project_from_template",json!({"parentPath":path,"projectName":input,"templateId":template,"initGit":true})),Response::Detail,cx));}
            }
            if let Some(parent)=self.directory["parent"].as_str(){content=content.child(self.action("parent".into(),"Parent folder".into(),rpc("list_directories",json!({"path":parent})),Response::Browse,cx));}
            for (i,d) in rows(&self.directory["dirs"]).iter().enumerate(){content=content.child(self.action(format!("directory-{i}"),s(d,"name").into(),rpc("list_directories",json!({"path":d["path"]})),Response::Browse,cx));}
        }
        if self.discovered.is_array(){content=content.child(heading("Discovered projects"));for (i,p) in rows(&self.discovered).iter().enumerate(){let path=s(p,"path").to_owned();let name=s(p,"name").to_owned();content=content.child(row().id(format!("discovered-{i}")).child(Label::new(format!("{name} · {path}"))).child(self.confirmation(format!("register-discovered-{i}"),"Register".into(),format!("Register {path}?"),Action::Register{path,name},cx)));}}
        if !self.detail.is_null(){content=content.child(heading("Operation details")).child(Label::new(serde_json::to_string_pretty(&self.detail).unwrap_or_default()));}
        if self.git.is_object(){
            content=content.child(heading(format!("Git status · {} · {}",s(&self.git,"branch"),self.git_project)));
            let path=&self.git_project;
            content=content.child(row().child(self.action("git-reload".into(),"Refresh Git".into(),rpc("git_status",json!({"projectPath":path})),Response::Git,cx)).child(self.action("git-remote".into(),"Remote URL".into(),rpc("git_remote_url",json!({"projectPath":path})),Response::Detail,cx)).child(self.action("git-branches".into(),"List branches".into(),rpc("git_branches",json!({"projectPath":path})),Response::Detail,cx)));
            if self.git["operation"].is_string(){for (command,label) in [("git_continue_operation","Continue Git operation"),("git_abort_operation","Abort Git operation")]{content=content.child(self.confirmation(format!("git-{command}"),label.into(),format!("{label} in {path}?"),rpc(command,json!({"projectPath":path})),cx));}}
            for a in ["fetch","pull","push"]{content=content.child(self.confirmation(format!("git-{a}"),a.into(),format!("Git {a} in {path}?"),rpc("git_remote_action",json!({"projectPath":path,"action":a})),cx));}
            if !input.trim().is_empty(){for (command,label,key) in [("git_commit","Commit","message"),("git_create_branch","Create branch","branch"),("git_checkout_branch","Switch branch","branch")]{let mut args=json!({"projectPath":path});args[key]=json!(input);content=content.child(self.confirmation(format!("git-{command}"),label.into(),format!("{label}: {input} in {path}?"),rpc(command,args),cx));}}
            for (i,f) in rows(&self.git["files"]).iter().take(200).enumerate(){let file=s(f,"path");let mut r=row().id(format!("git-file-{i}")).child(Label::new(format!("{} {}  {file}",s(f,"indexStatus"),s(f,"workTreeStatus"))));for (command,label) in [("git_stage","Stage"),("git_unstage","Unstage")]{r=r.child(self.confirmation(format!("{command}-{i}"),label.into(),format!("{label} {file}?"),rpc(command,json!({"projectPath":path,"paths":[file]})),cx));}r=r.child(self.action(format!("git-diff-{i}"),"Diff".into(),rpc("git_diff",json!({"projectPath":path,"filePath":file,"staged":f["staged"],"unstaged":f["unstaged"],"untracked":f["untracked"]})),Response::Detail,cx));content=content.child(r);}
        }
        content
    }
}
