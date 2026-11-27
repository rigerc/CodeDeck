use super::*;

impl Dashboard {
    pub(super) fn workspaces(&self, cx: &Context<Self>) -> Div {
        let mut content = column().child(heading(self.t("workspaces")));
        if let Some(snap) = &self.snapshot {
            let data = snap.parsed_state.data.as_ref();
            let projects = data.map(|d| d.projects.as_slice()).unwrap_or(&[]);
            let workspaces = data.map(|d| d.workspaces.as_slice()).unwrap_or(&[]);
            for (i,w) in workspaces.iter().enumerate() {
                let mut card = column().id(format!("workspace-{i}")).p_3().border_1().border_color(cx.theme().border).rounded_md().child(heading(w.name.clone()));
                let mut descriptions = Vec::new();
                for (j,a) in w.actions.iter().enumerate() {
                    let project = projects.iter().find(|p|p.id==a.project_id);
                    let command = project.and_then(|p|p.commands.iter().find(|c|Some(&c.id)==a.command_id.as_ref()));
                    let run_mode = a.extra.get("runMode").and_then(|v|v.as_str()).unwrap_or("");
                    let target = match a.kind.as_str() {
                        "runCommand" => command.map(|c|c.command.as_str()).unwrap_or_else(|| a.extra.get("command").and_then(|v|v.as_str()).unwrap_or("")),
                        "openUrl" => a.extra.get("url").and_then(|v|v.as_str()).unwrap_or(""),
                        _ => project.map(|p|p.path.as_str()).unwrap_or("Unknown project"),
                    };
                    let detail = format!("{} · {} · {target}", a.kind, run_mode);
                    descriptions.push(detail.clone());
                    card = card.child(Label::new(detail).id(format!("action-{j}")));
                }
                card = card.child(self.confirm_response(format!("launch-workspace-{i}"),"Launch set".into(),format!("Launch these configured actions on the host? Imported commands require your approval.\n{}",descriptions.join("\n")),Action::Request{route:"/workspaces/launch",body:json!({"id":w.id,"revision":snap.parsed_state.revision,"confirm":"LAUNCH","confirmTrusted":true})},Response::Workspace,cx));
                content = content.child(card);
            }
        }
        if !self.detail.is_null(){content=content.child(Label::new(serde_json::to_string_pretty(&self.detail).unwrap_or_default()));}
        content.child(Label::new("Launch-set editing remains available in the compatibility frontend."))
    }
}
