use super::*;

impl Dashboard {
    pub(super) fn workspaces(&self, cx: &Context<Self>) -> Div {
        let mut content = column().child(heading("Launch sets"));
        if let Some(snap) = &self.snapshot {
            for (i,w) in rows(&snap.state["data"]["workspaces"]).iter().enumerate() {
                let mut card = column().id(format!("workspace-{i}")).p_3().border_1().border_color(cx.theme().border).rounded_md().child(heading(s(w,"name").to_owned()));
                let mut descriptions = Vec::new();
                for (j,a) in rows(&w["actions"]).iter().enumerate() {
                    let project = rows(&snap.state["data"]["projects"]).iter().find(|p|p["id"]==a["projectId"]);
                    let command = project.and_then(|p|rows(&p["commands"]).iter().find(|c|c["id"]==a["commandId"]));
                    let target = match s(a,"type") {
                        "runCommand" => command.map(|c|s(c,"command")).unwrap_or_else(||s(a,"command")),
                        "openUrl" => s(a,"url"),
                        _ => project.map(|p|s(p,"path")).unwrap_or("Unknown project"),
                    };
                    let detail = format!("{} · {} · {target}",s(a,"type"),s(a,"runMode"));
                    descriptions.push(detail.clone());
                    card = card.child(Label::new(detail).id(format!("action-{j}")));
                }
                card = card.child(self.confirm_response(format!("launch-workspace-{i}"),"Launch set".into(),format!("Launch these configured actions on the host? Imported commands require your approval.\n{}",descriptions.join("\n")),Action::Request{route:"/workspaces/launch",body:json!({"id":w["id"],"revision":snap.state["revision"],"confirm":"LAUNCH","confirmTrusted":true})},Response::Workspace,cx));
                content = content.child(card);
            }
        }
        if !self.detail.is_null(){content=content.child(Label::new(serde_json::to_string_pretty(&self.detail).unwrap_or_default()));}
        content.child(Label::new("Launch-set editing remains available in the compatibility frontend."))
    }
}
