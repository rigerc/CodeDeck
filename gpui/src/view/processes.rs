use super::*;

impl Dashboard {
    pub(super) fn processes(&self,cx:&Context<Self>)->Div {
        let mut content=column().child(heading("Processes"));
        if let Some(snap)=&self.snapshot{for(i,p) in rows(&snap.state["processes"]).iter().enumerate(){
            let mut card=column().id(format!("process-card-{i}")).border_1().border_color(cx.theme().border).rounded_md().p_3().child(heading(format!("{} · {}",s(p,"label"),s(p,"status"))));
            if matches!(s(p,"status"),"running"|"starting") && p["pid"].is_number(){card=card.child(self.confirmation(format!("stop-{i}"),"Stop".into(),format!("Stop managed process {}",s(p,"label")),rpc("stop_process",json!({"pid":p["pid"]})),cx));}
            for (j,line) in rows(&p["logs"]).iter().rev().take(100).rev().enumerate(){if let Some(line)=line.as_str(){card=card.child(Label::new(line.to_owned()).id(format!("log-{j}")));}}
            content=content.child(card);
        }}content
    }

}
