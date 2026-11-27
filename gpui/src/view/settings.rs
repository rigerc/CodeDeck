use super::*;

impl Dashboard {
    pub(super) fn settings(&self, cx: &Context<Self>) -> Div {
        let mut content = column().child(heading(self.t("settings_title")));
        if let Some(snap) = &self.snapshot {
            let session = &snap.session;
            let settings = snap.parsed_state.data.as_ref().map(|d| &d.settings);
            let theme = settings.map(|s| s.theme.as_str()).unwrap_or("dark");
            let language = settings.map(|s| s.language.as_str()).unwrap_or("en");
            content = content
                .child(Label::new(format!(
                    "{}: {}",
                    self.t("local_endpoint"),
                    s(session, "localAddress")
                )))
                .child(Label::new(format!(
                    "LAN: {} · {}",
                    if session["lan"].as_bool() == Some(true) {
                        self.t("enabled")
                    } else {
                        self.t("disabled")
                    },
                    if session["tls"].as_bool() == Some(true) {
                        "HTTPS"
                    } else {
                        "HTTP"
                    }
                )));
            for (i, url) in rows(&session["addresses"])
                .iter()
                .filter_map(Value::as_str)
                .enumerate()
            {
                content = content.child(Label::new(format!("{url}/gpui/")).id(format!("lan-{i}")));
            }
            content = content.child(Label::new(self.t("lan_warning")));
            for (key, cur, values) in [
                ("theme", theme, &["dark", "light", "system"][..]),
                ("language", language, &["en", "de"][..]),
            ] {
                let mut r = row().child(Label::new(format!("{key}: {cur}")));
                for v in values {
                    r = r.child(self.action(
                        format!("setting-{key}-{v}"),
                        (*v).into(),
                        Action::Edit(ConfigEdit::Setting {
                            key,
                            value: json!(v),
                        }),
                        Response::Ordinary,
                        cx,
                    ));
                }
                content = content.child(r);
            }
            content = content.child(Label::new(self.t("settings_saved_note")));
        }
        content
    }
}
