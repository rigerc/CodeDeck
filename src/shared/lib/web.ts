import type { AppData, ProcessRun } from "../types/models";
export const isWebRuntime = () => typeof document !== "undefined" && document.querySelector('meta[name="codedeck-runtime"][content="web"]') !== null;
let token = "";
let revision = 0;
let initial: AppData | undefined;
let lastConfig = "";
let pending: Promise<void> = Promise.resolve();
let queued = 0;
let conflicted = false;
let roots: string[] = [];
let onError: (message: string) => void = (message) => console.error(message);
type StateResponse = {
    revision: number;
    data: AppData | null;
    processes: ProcessRun[];
};
export async function webRequest<T>(route: string, method = "GET", data?: unknown): Promise<T> {
    const response = await fetch(`/api/v1${route}`, {
        method, credentials: "same-origin", cache: "no-store",
        headers: { "X-CodeDeck-Token": token, ...(data === undefined ? {} : { "Content-Type": "application/json" }) },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
    const result = await response.json();
    if (!response.ok)
        throw new Error(result.error || `HTTP ${response.status}`);
    return result as T;
}
export async function webRpc<T>(command: string, args?: Record<string, unknown>): Promise<T> {
    await pending;
    if (conflicted)
        throw new Error("Configuration is out of sync. Export any unsaved changes and reload CodeDeck.");
    return (await webRequest<{
        result: T;
    }>("/rpc", "POST", { command, args })).result;
}
function config(data: AppData) {
    const { processHistory: _history, ...rest } = data;
    const { githubToken: _secret, ...settings } = rest.settings;
    return { ...rest, settings };
}
function clientToken() { try {
    return sessionStorage.getItem("codedeck-web-github-token") || "";
}
catch {
    return "";
} }
export function webInitialData() { return initial; }
export async function initializeWeb(normalize: (input: unknown) => AppData) {
    const session = await webRequest<{
        token: string;
        roots: string[];
    }>("/session");
    token = session.token;
    roots = session.roots;
    const remote = await webRequest<StateResponse>("/state");
    revision = remote.revision;
    initial = normalize(remote.data);
    initial.processHistory = remote.processes;
    initial.settings.githubToken = clientToken();
    if (!initial.settings.defaultProjectDir)
        initial.settings.defaultProjectDir = roots[0] || "";
    lastConfig = remote.data ? JSON.stringify(config(initial)) : "";
}
export function saveWebData(data: AppData) {
    try {
        sessionStorage.setItem("codedeck-web-github-token", data.settings.githubToken);
    }
    catch { /* browser policy */ }
    const clean = config(data), signature = JSON.stringify(clean);
    if (signature === lastConfig || conflicted)
        return;
    lastConfig = signature;
    queued++;
    pending = pending.then(async () => {
        if (conflicted)
            return;
        try {
            const result = await webRequest<{
                revision: number;
            }>("/state", "PUT", { revision, data: clean });
            revision = result.revision;
        }
        catch (error) {
            conflicted = true;
            onError(`${String(error)}. Export unsaved configuration before reloading.`);
        }
    }).finally(() => { queued--; });
}
export function subscribeWebState(normalize: (input: unknown) => AppData, receive: (data: AppData | null, processes: ProcessRun[]) => void, error: (message: string) => void) {
    onError = error;
    let closed = false, refreshing = false, reconnect: number | undefined;
    const controller = new AbortController();
    async function refresh() {
        if (closed || refreshing)
            return;
        refreshing = true;
        try {
            const remote = await webRequest<StateResponse>("/state");
            if (closed)
                return;
            if (remote.revision > revision && queued === 0 && !conflicted && remote.data) {
                const next = normalize(remote.data);
                next.settings.githubToken = clientToken();
                next.processHistory = remote.processes;
                revision = remote.revision;
                lastConfig = JSON.stringify(config(next));
                receive(next, remote.processes);
            }
            else
                receive(null, remote.processes);
        }
        catch (e) {
            if (!closed)
                error(`Local server unavailable: ${String(e)}`);
        }
        finally {
            refreshing = false;
        }
    }
    async function connect() {
        try {
            const response = await fetch("/api/v1/events", { headers: { "X-CodeDeck-Token": token }, credentials: "same-origin", signal: controller.signal });
            if (!response.ok || !response.body)
                throw Error(`Event stream: ${response.status}`);
            const reader = response.body.getReader(), decoder = new TextDecoder();
            let buffer = "";
            while (!closed) {
                const result = await reader.read();
                if (result.done)
                    break;
                buffer += decoder.decode(result.value, { stream: true });
                const frames = buffer.split("\n\n");
                buffer = frames.pop() || "";
                if (frames.some(frame => /^event: (state|processes|process-output|process-exit)/m.test(frame)))
                    void refresh();
            }
        }
        catch { /* polling still works */ }
        if (!closed)
            reconnect = window.setTimeout(() => void connect(), 2000);
    }
    const timer = window.setInterval(() => void refresh(), 1500);
    void connect();
    void refresh();
    return () => { closed = true; controller.abort(); window.clearInterval(timer); if (reconnect !== undefined)
        window.clearTimeout(reconnect); };
}
type DirectoryListing = {
    path: string;
    parent: string | null;
    roots: string[];
    dirs: {
        name: string;
        path: string;
    }[];
};
export function pickHostDirectory(defaultPath?: string): Promise<string | null> {
    return new Promise(resolve => {
        const dialog = document.createElement("dialog");
        dialog.className = "host-picker";
        const title = document.createElement("h2");
        title.textContent = "Select a directory on the CodeDeck host";
        const input = document.createElement("input");
        input.value = defaultPath || roots[0] || "";
        input.setAttribute("aria-label", "Host directory path");
        const controls = document.createElement("div");
        controls.className = "host-picker__controls";
        const list = document.createElement("div");
        list.className = "host-picker__list";
        const status = document.createElement("p");
        status.setAttribute("role", "status");
        const button = (label: string, action: () => void) => { const b = document.createElement("button"); b.type = "button"; b.className = "button button--secondary"; b.textContent = label; b.onclick = action; return b; };
        let selected = "", finished = false, request = 0;
        const finish = (value: string | null) => { if (finished)
            return; finished = true; dialog.close(); dialog.remove(); resolve(value); };
        const choose = button("Select", () => { if (selected)
            finish(selected); });
        choose.disabled = true;
        async function navigate(p?: string) {
            const id = ++request;
            choose.disabled = true;
            status.textContent = "Loading…";
            try {
                const r = await webRpc<DirectoryListing>("list_directories", { path: p });
                if (id !== request || finished)
                    return;
                selected = r.path;
                input.value = r.path;
                list.replaceChildren();
                if (r.parent) {
                    const parent = r.parent;
                    list.append(button("↑ Parent", () => void navigate(parent)));
                }
                for (const root of r.roots)
                    if (root !== r.path)
                        list.append(button(root, () => void navigate(root)));
                for (const d of r.dirs)
                    list.append(button(d.name, () => void navigate(d.path)));
                status.textContent = `${r.dirs.length} directories`;
                choose.disabled = false;
            }
            catch (e) {
                if (id === request) {
                    status.textContent = String(e);
                    list.replaceChildren();
                    for (const root of roots)
                        list.append(button(root, () => void navigate(root)));
                }
            }
        }
        input.onkeydown = e => { if (e.key === "Enter") {
            e.preventDefault();
            void navigate(input.value);
        } };
        controls.append(button("Go", () => void navigate(input.value)), choose, button("Cancel", () => finish(null)));
        dialog.append(title, input, controls, status, list);
        dialog.addEventListener("cancel", e => { e.preventDefault(); finish(null); });
        document.body.append(dialog);
        dialog.showModal();
        void navigate(input.value || undefined);
    });
}
export async function uploadConfiguration(): Promise<string | null> {
    return new Promise(resolve => { const input = document.createElement("input"); input.type = "file"; input.accept = ".json,application/json"; input.onchange = () => { const f = input.files?.[0]; if (!f) {
        resolve(null);
        return;
    } if (f.size > 8 * 1024 * 1024) {
        resolve(null);
        return;
    } void f.text().then(resolve, () => resolve(null)); }; input.addEventListener("cancel", () => resolve(null)); input.click(); });
}
export function downloadConfiguration(data: unknown) { const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" })); const a = document.createElement("a"); a.href = url; a.download = `code-deck-backup-${new Date().toISOString().slice(0, 10)}.json`; a.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
