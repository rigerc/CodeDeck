import { useEffect, useState } from "react";
import { Modal } from "../../shared/components/Modal";
import { Icon } from "../../shared/components/Icon";
import { webRequest } from "../../shared/lib/web";
import type { Project } from "../../shared/types/models";
type Entry = {
    path: string;
    category: string;
    logicalBytes: number;
    allocatedBytes: number;
    reclaimableBytes: number;
};
type Candidate = Entry & {
    id: string;
    unsafe: boolean;
    root?: string;
};
type Scan = Entry & {
    projectId: string;
    root: string;
    scannedAt: string;
    partial: boolean;
    errors: string[];
    candidates: Candidate[];
    entries: Entry[];
    entriesTruncated: boolean;
    candidatesTruncated: boolean;
    files: number;
    directories: number;
    allocatedEstimated: boolean;
    byCategory: Record<string, Entry>;
};
type Disk = {
    path: string;
    totalBytes: number;
    usedBytes: number;
    freeBytes: number;
};
type Job = {
    id: string;
    root: string;
    status: string;
    visited: number;
    error?: string;
};
type Cleanup = {
    id: string;
    createdAt: string;
    status: string;
    items: {
        root: string;
        path: string;
        status: string;
        error?: string;
        logicalBytes: number;
        reclaimableBytes: number;
    }[];
};
type Overview = {
    scans: Scan[];
    disks: Disk[];
    jobs: Job[];
    cleanup: Cleanup[];
};
type Plan = {
    id: string;
    expiresAt: number;
    items: (Candidate & {
        root: string;
        eligible: boolean;
        reason?: string;
    })[];
};
export const bytes = (n: number) => { if (!Number.isFinite(n))
    return "—"; const units = ["B", "KiB", "MiB", "GiB", "TiB"]; let i = 0; while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
} return `${n.toLocaleString(undefined, { maximumFractionDigits: i === 0 ? 0 : 1 })} ${units[i]}`; };
const key = (root: string, id: string) => `${root}\u0000${id}`;
export function StoragePanel({ open, onClose, projects, focusProjectId }: {
    open: boolean;
    onClose: () => void;
    projects: Project[];
    focusProjectId?: string;
}) {
    const [overview, setOverview] = useState<Overview>();
    const [error, setError] = useState("");
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);
    const [selected, setSelected] = useState<string[]>([]);
    const [expanded, setExpanded] = useState<string[]>([]);
    const [plan, setPlan] = useState<Plan>();
    const [sort, setSort] = useState("size");
    useEffect(() => { if (open && focusProjectId)
        setExpanded(old => old.includes(focusProjectId) ? old : [...old, focusProjectId]); }, [open, focusProjectId]);
    async function refresh() { try {
        setOverview(await webRequest<Overview>("/storage/overview"));
    }
    catch (e) {
        setError(String(e));
    } }
    useEffect(() => { if (!open)
        return; void refresh(); const timer = window.setInterval(() => void refresh(), 2000); return () => window.clearInterval(timer); }, [open]);
    async function operation(action: () => Promise<void>) { setBusy(true); setError(""); setMessage(""); try {
        await action();
        await refresh();
    }
    catch (e) {
        setError(String(e));
    }
    finally {
        setBusy(false);
    } }
    const scans = overview?.scans || [], jobs = overview?.jobs || [];
    const scanFor = (p: Project) => scans.find(s => s.projectId === p.id);
    const ordered = [...projects].sort((a, b) => a.id === focusProjectId ? -1 : b.id === focusProjectId ? 1 : sort === "name" ? a.name.localeCompare(b.name) : (scanFor(b)?.logicalBytes || 0) - (scanFor(a)?.logicalBytes || 0));
    const allCandidates = scans.flatMap(s => s.candidates.map(c => ({ ...c, root: s.root })));
    const chosen = allCandidates.filter(c => selected.includes(key(c.root, c.id)));
    const independent = scans.filter(s => !scans.some(t => t.root !== s.root && (s.root.startsWith(t.root + "/") || s.root.startsWith(t.root + "\\"))));
    const unique = [...new Map(independent.map(s => [s.root, s])).values()];
    return <Modal open={open} onClose={onClose} title="Storage management" eyebrow="CodeDeck host" size="fullscreen">
  <div className="storage-view">
    {new URLSearchParams(location.search).has("projectPath") && !focusProjectId && <p role="status">This native project is not registered at the same path in the shared server. Register or import it in the shared dashboard before scanning.</p>}
    <div className="storage-toolbar"><p>Scan registered project folders, inspect generated artifacts, and quarantine selected cleanup candidates.</p><button className="button button--secondary" disabled={busy || !projects.length} onClick={() => void operation(async () => { const result = await webRequest<{results:{job?:unknown;error?:string}[]}>("/storage/scan-all", "POST", {}); setMessage(`${result.results.filter(r => r.job).length} scans queued; ${result.results.filter(r => r.error).length} failed.`); })}><Icon name="refresh"/> Scan all projects</button></div>
    {error && <p role="alert" className="storage-alert">{error}</p>}{message && <p role="status">{message}</p>}
    <div className="storage-metrics"><div><small>Scanned projects</small><strong>{scans.length} / {projects.length}</strong></div><div><small>Logical project size (nested roots excluded)</small><strong>{bytes(unique.reduce((n, s) => n + s.logicalBytes, 0))}</strong></div><div><small>Selected estimated reclaimable</small><strong>{bytes(chosen.reduce((n, c) => n + c.reclaimableBytes, 0))}</strong></div></div>
    <h3>Volumes</h3><div className="storage-disks">{(overview?.disks || []).map(d => <div key={d.path} className="storage-card"><strong title={d.path}>{d.path}</strong><progress max={Math.max(1, d.totalBytes)} value={d.usedBytes}/><small>{bytes(d.usedBytes)} used · {bytes(d.freeBytes)} available · {bytes(d.totalBytes)} total</small></div>)}</div>
    <div className="storage-toolbar"><h3>Projects</h3><label>Sort <select value={sort} onChange={e => setSort(e.target.value)}><option value="size">Size (largest first)</option><option value="name">Name</option></select></label></div>
    {!projects.length && <p>Register projects on the dashboard before scanning.</p>}
    {ordered.map(p => {
            const s = scanFor(p), job = [...jobs].reverse().find(j => j.root === p.path || j.root === s?.root);
            const running = job && ["running", "queued"].includes(job.status);
            return <section className="storage-card" key={p.id}>
       <div className="storage-toolbar"><div><strong>{p.name}</strong><small className="storage-path">{p.path}</small></div><div>{s ? <><strong>{bytes(s.logicalBytes)}</strong><small className="storage-path">{bytes(s.allocatedBytes)} allocated{s.allocatedEstimated ? " (estimated)" : ""}</small></> : "Not scanned"}</div><button className="button button--secondary" disabled={busy || !!running} onClick={() => void operation(async () => { await webRequest("/storage/scan", "POST", { root: p.path }); })}>Scan</button>{running && <button className="button button--secondary" onClick={() => void operation(async () => { await webRequest("/storage/cancel", "POST", { id: job.id }); })}>Cancel</button>}<button className="button button--secondary" disabled={!s} onClick={() => setExpanded(old => old.includes(p.id) ? old.filter(x => x !== p.id) : [...old, p.id])}>{expanded.includes(p.id) ? "Hide" : "Details"}</button></div>
       {job && <small role="status">{job.status} · {job.visited.toLocaleString()} entries {job.error || ""}</small>}{s && <><small className="storage-path">{s.files.toLocaleString()} files · {s.directories.toLocaleString()} directories · {new Date(s.scannedAt).toLocaleString()}{s.partial ? " · Incomplete scan — cleanup blocked" : ""}</small><div className="storage-segments">{Object.entries(s.byCategory).map(([category, v]) => <span key={category} className={`storage-segment storage-segment--${category}`} title={`${category}: ${bytes(v.logicalBytes)}`} style={{ flex: Math.max(v.logicalBytes, 1) }}/>)}</div><div className="storage-legend">{Object.entries(s.byCategory).map(([category, v]) => <span key={category}>{category}: {bytes(v.logicalBytes)}</span>)}</div></>}
       {s && expanded.includes(p.id) && <><h4>Generated artifact candidates</h4>{s.candidatesTruncated && <small>Candidate list capped; scan smaller project roots for the remainder.</small>}{s.candidates.length === 0 && <small>No recognized generated directories.</small>}{s.candidates.map(c => <label className="storage-row" key={c.id}><input type="checkbox" disabled={c.unsafe || s.partial || busy || !!running} checked={selected.includes(key(s.root, c.id))} onChange={e => { const k = key(s.root, c.id); setSelected(old => e.target.checked ? [...old, k] : old.filter(x => x !== k)); setPlan(undefined); }}/><span>{c.path}<small>{c.category}{c.unsafe ? " · protected content" : " · requires validation"}</small></span><strong>{bytes(c.logicalBytes)}</strong></label>)}<h4>Largest entries (up to four levels deep)</h4><small>Aggregates include children; do not sum overlapping rows.{s.entriesTruncated ? " The result list is capped." : ""}</small><div className="storage-entries">{s.entries.slice(0, 200).map(e => <div className="storage-row" key={e.path}><span>{e.path}<small>{e.category}</small></span><strong>{bytes(e.logicalBytes)}</strong></div>)}</div>{s.errors.map(e => <small className="storage-path" key={e}>{e}</small>)}</>}
    </section>;
        })}
    <div className="storage-toolbar"><h3>Cleanup review</h3><button className="button button--secondary" disabled={!chosen.length || busy} onClick={() => void operation(async () => { setPlan(await webRequest<Plan>("/storage/preview", "POST", { items: chosen.map(c => ({ root: c.root, id: c.id })) })); })}>Validate {chosen.length} selected</button></div><p>Only Git-ignored, untracked, recognized artifacts are eligible. Quarantine moves files on the same volume; it does not immediately free disk space. Programs may need to rebuild or reinstall dependencies.</p>
    {plan && <div className="storage-card"><strong>Validated plan · expires in five minutes</strong>{plan.items.map(c => <div className="storage-row" key={key(c.root, c.id)}><span>{c.root} / {c.path}<small>{c.eligible ? "Eligible for quarantine" : c.reason}</small></span><strong>{bytes(c.reclaimableBytes)}</strong></div>)}<button className="button button--secondary" disabled={busy || !plan.items.some(c => c.eligible)} onClick={() => { if (!window.confirm("Move the eligible generated directories to reversible CodeDeck quarantine? This may require reinstalling dependencies or rebuilding."))
        return; void operation(async () => { const result = await webRequest<Cleanup>("/storage/execute", "POST", { planId: plan.id, confirm: "QUARANTINE" }); setMessage(`Quarantined ${result.items.filter(i => i.status === "quarantined").length} directories. Review results below.`); setPlan(undefined); setSelected([]); }); }}>Quarantine eligible directories</button></div>}
    <h3>Cleanup journal</h3>{(overview?.cleanup || []).map(run => <section className="storage-card" key={run.id}><small>{new Date(run.createdAt).toLocaleString()} · {run.status}</small>{run.items.map((item, index) => <div className="storage-row" key={`${run.id}:${index}`}><span>{item.root} / {item.path}<small>{item.status} {item.error || ""} · {bytes(item.logicalBytes)}</small></span>{item.status === "quarantined" && <><button className="button button--secondary" disabled={busy} onClick={() => { if (window.confirm("Restore this directory to its original path?"))
        void operation(async () => { await webRequest("/storage/restore", "POST", { id: run.id, index, confirm: "RESTORE" }); setMessage("Restored."); }); }}>Restore</button><button className="button button--secondary" disabled={busy} onClick={() => { if (window.prompt("Permanently delete the quarantined directory? Type PURGE to confirm.") !== "PURGE")
        return; void operation(async () => { await webRequest("/storage/purge", "POST", { id: run.id, index, confirm: "PURGE" }); setMessage("Permanently removed. Disk availability refreshed."); }); }}>Purge…</button></>}</div>)}</section>)}
  </div>
 </Modal>;
}
