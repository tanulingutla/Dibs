import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./ui/App";
import "./ui/styles.css";
import "./ui/features.css";

async function start() {
  // Design mode only (vite --mode design): seed sample data into the in-memory store first.
  if (import.meta.env.MODE === "design" && !new URLSearchParams(location.search).has("signedout")) {
    await (await import("./design/seed")).seedDesignData().catch((e) => console.warn("design seed failed", e));
  }
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
void start();
