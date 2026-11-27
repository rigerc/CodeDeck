use super::*;

impl Dashboard {
    pub(super) fn storage(&self, cx: &Context<Self>) -> Div {
        let mut content = column()
            .child(heading("Storage · host filesystem"))
            .child(self.action(
                "scan-all".into(),
                "Scan all registered projects".into(),
                Action::Request {
                    route: "/storage/scan-all",
                    body: json!({}),
                },
                Response::BulkScan,
                cx,
            ));
        let Some(snap) = &self.snapshot else {
            return content;
        };
        let scans = rows(&snap.storage["scans"]);
        let projects = rows(&snap.state["data"]["projects"]);
        let estimated: u64 = scans
            .iter()
            .flat_map(|scan| rows(&scan["candidates"]).iter().map(move |c| (scan, c)))
            .filter(|(scan, c)| {
                self.selected
                    .contains(&(s(scan, "root").to_owned(), s(c, "id").to_owned()))
            })
            .map(|(_, c)| c["reclaimableBytes"].as_u64().unwrap_or(0))
            .sum();
        content=content.child(Label::new(format!("{} / {} projects scanned · {} selected estimated reclaimable (before server validation)",scans.len(),projects.len(),size(&json!(estimated)))));
        for (i, disk) in snap.parsed_storage.disks.iter().enumerate() {
            content = content.child(
                column()
                    .id(format!("disk-{i}"))
                    .p_3()
                    .border_1()
                    .border_color(cx.theme().border)
                    .rounded_md()
                    .child(heading(disk.path.clone()))
                    .child(Label::new(format!(
                        "{} available · {} used · {} total",
                        size(&json!(disk.free_bytes)),
                        size(&json!(disk.used_bytes)),
                        size(&json!(disk.total_bytes))
                    ))),
            );
        }
        for (i, p) in rows(&snap.state["data"]["projects"]).iter().enumerate() {
            let mut card = column()
                .id(format!("storage-card-{i}"))
                .p_3()
                .border_1()
                .border_color(cx.theme().border)
                .rounded_md()
                .child(heading(s(p, "name").to_owned()))
                .child(self.action(
                    format!("storage-scan-{i}"),
                    "Scan project".into(),
                    Action::Request {
                        route: "/storage/scan",
                        body: json!({"root":p["path"]}),
                    },
                    Response::Ordinary,
                    cx,
                ));
            if let Some(scan) = rows(&snap.storage["scans"])
                .iter()
                .find(|scan| scan["projectId"] == p["id"])
            {
                card = card.child(Label::new(format!(
                    "{} logical · {} allocated · {} · {} files · {} directories · {}",
                    size(&scan["logicalBytes"]),
                    size(&scan["allocatedBytes"]),
                    if scan["partial"].as_bool() == Some(true) {
                        "Partial scan"
                    } else {
                        "Snapshot"
                    },
                    scan["files"],
                    scan["directories"],
                    s(scan, "scannedAt")
                )));
                if let Some(categories) = scan["byCategory"].as_object() {
                    for (cat, stats) in categories {
                        card = card.child(
                            Label::new(format!("{cat}: {}", size(&stats["logicalBytes"])))
                                .id(format!("category-{cat}")),
                        );
                    }
                }
                for (j, c) in rows(&scan["candidates"]).iter().take(100).enumerate() {
                    let key = (s(scan, "root").to_owned(), s(c, "id").to_owned());
                    let selected = self.selected.contains(&key);
                    let unsafe_item = c["unsafe"].as_bool() == Some(true)
                        || scan["partial"].as_bool() == Some(true);
                    card = card.child(
                        row()
                            .id(format!("candidate-{j}"))
                            .child(Label::new(format!(
                                "{} · {} · {}",
                                s(c, "path"),
                                size(&c["reclaimableBytes"]),
                                if unsafe_item {
                                    "Protected"
                                } else {
                                    "Candidate"
                                }
                            )))
                            .child(
                                Button::new(format!("select-{i}-{j}"))
                                    .label(if selected { "Deselect" } else { "Select" })
                                    .disabled(
                                        self.busy
                                            || unsafe_item
                                            || (!selected && self.selected.len() >= 100),
                                    )
                                    .on_click(cx.listener(move |this, _, _, cx| {
                                        if !this.selected.remove(&key) {
                                            this.selected.insert(key.clone());
                                        }
                                        this.plan = Value::Null;
                                        cx.notify();
                                    })),
                            ),
                    );
                }
                card = card.child(Label::new(
                    "Largest directory/file entries (overlapping; not additive)",
                ));
                for (j, e) in rows(&scan["entries"]).iter().take(30).enumerate() {
                    card = card.child(
                        Label::new(format!("{} · {}", s(e, "path"), size(&e["logicalBytes"])))
                            .id(format!("entry-{j}")),
                    );
                }
            }
            content = content.child(card);
        }
        for (i, j) in snap.parsed_storage.jobs.iter().enumerate().rev().take(20) {
            let visited = j.extra.get("visited").and_then(|v| v.as_u64()).unwrap_or(0);
            let err = j.extra.get("error").and_then(|v| v.as_str()).unwrap_or("");
            let mut r = row().id(format!("scan-job-{i}")).child(Label::new(format!(
                "{} · {} · {} visited · {}",
                j.root, j.status, visited, err
            )));
            if matches!(j.status.as_str(), "queued" | "running") {
                r = r.child(self.action(
                    format!("cancel-{i}"),
                    "Cancel scan".into(),
                    Action::Request {
                        route: "/storage/cancel",
                        body: json!({"id":j.id}),
                    },
                    Response::Ordinary,
                    cx,
                ));
            }
            content = content.child(r);
        }
        content=content.child(row().child(Label::new(format!("{} candidates selected (maximum 100)",self.selected.len()))).child(self.action("preview-selected".into(),"Validate selected".into(),Action::Request{route:"/storage/preview",body:json!({"items":self.selected.iter().map(|(root,id)|json!({"root":root,"id":id})).collect::<Vec<_>>()})},Response::Preview,cx).disabled(self.busy||self.selected.is_empty())).child(Button::new("clear-selected").label("Clear selection").on_click(cx.listener(|this,_,_,cx|{this.selected.clear();this.plan=Value::Null;cx.notify();}))));
        if self.plan.is_object() {
            let mut review = column()
                .border_1()
                .border_color(cx.theme().border)
                .rounded_md()
                .p_3()
                .child(heading(
                    "Validated cleanup preview (expires after five minutes)",
                ));
            let eligible = rows(&self.plan["items"])
                .iter()
                .any(|i| i["eligible"].as_bool() == Some(true));
            for (j, i) in rows(&self.plan["items"]).iter().enumerate() {
                review = review.child(
                    Label::new(format!(
                        "{} / {} · {} · {}",
                        s(i, "root"),
                        s(i, "path"),
                        size(&i["reclaimableBytes"]),
                        if i["eligible"].as_bool() == Some(true) {
                            "Eligible"
                        } else {
                            s(i, "reason")
                        }
                    ))
                    .id(format!("plan-item-{j}")),
                );
            }
            if eligible {
                review=review.child(self.confirmation("quarantine".into(),"Quarantine reviewed candidates".into(),"Move only server-validated artifacts to reversible quarantine. Reinstall/rebuild may be needed; disk space is not immediately freed.".into(),Action::Request{route:"/storage/execute",body:json!({"planId":self.plan["id"],"confirm":"QUARANTINE"})},cx));
            }
            content = content.child(review);
        }
        content = content.child(heading("Cleanup journal"));
        for (i, run) in snap.parsed_storage.cleanup.iter().enumerate() {
            for (j, item) in run.items.iter().enumerate() {
                let logical = item
                    .extra
                    .get("logicalBytes")
                    .cloned()
                    .unwrap_or(Value::Null);
                let err = item
                    .extra
                    .get("error")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let mut r = row()
                    .id(format!("journal-{i}-{j}"))
                    .child(Label::new(format!(
                        "{} · {} · {} · {}",
                        item.path,
                        item.status,
                        size(&logical),
                        err
                    )));
                if item.status == "quarantined" {
                    r = r
                        .child(self.confirmation(
                            format!("restore-{i}-{j}"),
                            "Restore".into(),
                            format!("Restore {} to its original location?", item.path),
                            Action::Request {
                                route: "/storage/restore",
                                body: json!({"id":run.id,"index":j,"confirm":"RESTORE"}),
                            },
                            cx,
                        ))
                        .child(self.confirmation(
                            format!("purge-{i}-{j}"),
                            "Permanently purge".into(),
                            format!(
                                "Permanently delete quarantined {}? This cannot be undone.",
                                item.path
                            ),
                            Action::Request {
                                route: "/storage/purge",
                                body: json!({"id":run.id,"index":j,"confirm":"PURGE"}),
                            },
                            cx,
                        ));
                }
                content = content.child(r);
            }
        }
        content.child(Label::new(
            "Quarantine does not free disk space until purged; permanent purge cannot be undone.",
        ))
    }
}
