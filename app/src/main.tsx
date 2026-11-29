import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./ui/App";
import "./ui/styles.css";
import "./ui/features.css";

async function start() {
  // Design mode only (vite --mode design): seed sample data into the in-memory store first.
  if (import.meta.env.MODE === "design") await (await import("./design/seed")).seedDesignData();
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
void start();
