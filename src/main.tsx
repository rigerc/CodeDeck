import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import "./styles.css";
import { isWebRuntime, initializeWeb } from "./shared/lib/web";
import { normalizeData } from "./shared/lib/storage";

const root = createRoot(document.getElementById("root")!);
async function boot() {
  try {
    if (isWebRuntime()) await initializeWeb(normalizeData);
    root.render(<StrictMode><App /></StrictMode>);
  } catch (error) {
    root.render(<main style={{ padding: 32 }}><h1>CodeDeck connection failed</h1><p>{String(error)}</p><button className="button button--secondary" onClick={() => location.reload()}>Retry</button></main>);
  }
}
void boot();
