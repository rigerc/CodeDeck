use super::*;

impl Dashboard {
    pub(super) fn processes(&self, cx: &Context<Self>) -> Div {
        let mut content = column().child(heading("Processes"));
        if let Some(snap) = &self.snapshot {
            for (i, p) in snap.parsed_state.processes.iter().enumerate() {
                let mut card = column()
                    .id(format!("process-card-{i}"))
                    .border_1()
                    .border_color(cx.theme().border)
                    .rounded_md()
                    .p_3()
                    .child(heading(format!("{} · {}", p.label, p.status)));
                if matches!(p.status.as_str(), "running" | "starting") {
                    if let Some(pid) = p.pid {
                        card = card.child(self.confirmation(
                            format!("stop-{i}"),
                            "Stop".into(),
                            format!("Stop managed process {}", p.label),
                            rpc("stop_process", json!({"pid":pid})),
                            cx,
                        ));
                    }
                }
                for (j, line) in p.logs.iter().rev().take(100).rev().enumerate() {
                    card = card.child(Label::new(line.clone()).id(format!("log-{j}")));
                }
                content = content.child(card);
            }
        }
        content
    }
}
