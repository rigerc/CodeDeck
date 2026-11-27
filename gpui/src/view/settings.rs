use super::*;

impl Dashboard {
    pub(super) fn settings(&self,cx:&Context<Self>)->Div {
        let mut content=column().child(heading("Settings & LAN access"));
        if let Some(snap)=&self.snapshot{let settings=&snap.state["data"]["settings"];let session=&snap.session;
            content=content.child(Label::new(format!("Local endpoint: {}",s(session,"localAddress")))).child(Label::new(format!("LAN: {} · {}",if session["lan"].as_bool()==Some(true){"enabled"}else{"disabled"},if session["tls"].as_bool()==Some(true){"HTTPS"}else{"HTTP"})));
            for (i,url) in rows(&session["addresses"]).iter().filter_map(Value::as_str).enumerate(){content=content.child(Label::new(format!("{url}/gpui/")).id(format!("lan-{i}")));}
            content=content.child(Label::new("LAN mode requires server startup options and credentials. Do not expose to the internet. Prefer HTTPS."));
            for (key,values) in [("theme",&["dark","light","system"][..]),("language",&["en","de"][..])]{let mut r=row().child(Label::new(format!("{key}: {}",s(settings,key))));for v in values {r=r.child(self.action(format!("setting-{key}-{v}"),(*v).into(),Action::Edit(ConfigEdit::Setting{key,value:json!(v)}),Response::Ordinary,cx));}content=content.child(r);}
            content=content.child(Label::new("Theme and language preferences are saved to shared settings; full GPUI theme and translation mapping remains pending."));
        }content
    }

}
