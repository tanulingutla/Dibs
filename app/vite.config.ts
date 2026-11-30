import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const here = fileURLToPath(new URL(".", import.meta.url));

/** Emits manifest.json for the extension build, filling values from env (never committed). */
function extensionManifest(env: Record<string, string>): Plugin {
  return {
    name: "earlybird-extension-manifest",
    generateBundle() {
      const manifest = JSON.parse(readFileSync(resolve(here, "extension/manifest.json"), "utf8"));
      if (env.VITE_EXTENSION_OAUTH_CLIENT_ID) manifest.oauth2.client_id = env.VITE_EXTENSION_OAUTH_CLIENT_ID;
      else {
        // No OAuth client: ship without the Google-account features (Gmail sync) rather than a placeholder.
        delete manifest.oauth2;
        manifest.permissions = manifest.permissions.filter((p: string) => p !== "identity");
        manifest.host_permissions = manifest.host_permissions.filter((h: string) => !h.includes("gmail.googleapis.com"));
        console.warn("\n[manifest] VITE_EXTENSION_OAUTH_CLIENT_ID is empty: built without Gmail sync.\n");
      }
      if (env.VITE_EXTENSION_KEY) manifest.key = env.VITE_EXTENSION_KEY;
      // Let the hosted dashboard hand deep links (from new-job emails) to the extension.
      if (env.VITE_DASHBOARD_URL) {
        const origin = new URL(env.VITE_DASHBOARD_URL).origin;
        manifest.externally_connectable.matches = [...new Set([...manifest.externally_connectable.matches, `${origin}/*`])];
      }
      this.emitFile({ type: "asset", fileName: "manifest.json", source: JSON.stringify(manifest, null, 2) });
      for (const size of [16, 48, 128]) {
        this.emitFile({
          type: "asset",
          fileName: `icons/icon${size}.png`,
          source: readFileSync(resolve(here, `extension/icons/icon${size}.png`)),
        });
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode === "extension" ? "extension" : mode, here, "VITE_");
  const isExtension = mode === "extension";
  // Design mode: the real UI on in-memory Firebase stand-ins + sample data, for layout work and screenshots.
  const isDesign = mode === "design";
  const design = (f: string) => resolve(here, `src/design/${f}.ts`);

  return {
    root: here,
    plugins: [react(), ...(isExtension ? [extensionManifest(env)] : [])],
    // Read .env.local for every mode so one config file serves both builds.
    envDir: here,
    define: { __IS_EXTENSION__: JSON.stringify(isExtension) },
    resolve: {
      alias: isDesign
        ? [
            { find: /^firebase\/firestore$/, replacement: design("firestore") },
            { find: /^firebase\/(app|app-check|remote-config)$/, replacement: design("platform") },
            { find: /^firebase\/ai$/, replacement: design("ai") },
            { find: /^firebase\/functions$/, replacement: design("functions") },
            { find: /^auth-sdk$/, replacement: design("auth") },
            { find: /^#google-sign-in$/, replacement: design("auth") },
          ]
        : {
            // MV3 extensions must use the web-extension build of Auth (no remote code / popups).
            "auth-sdk": isExtension ? "firebase/auth/web-extension" : "firebase/auth",
            "#google-sign-in": resolve(here, `src/firebase/googleSignIn.${isExtension ? "ext" : "web"}.ts`),
          },
    },
    build: {
      outDir: isExtension ? "dist-ext" : "dist-web",
      emptyOutDir: true,
      sourcemap: true,
      chunkSizeWarningLimit: 1200,
      rollupOptions: {
        input: (isExtension
          ? { sidepanel: resolve(here, "sidepanel.html"), background: resolve(here, "src/background.ts") }
          : { index: resolve(here, "index.html") }) as Record<string, string>,
        output: isExtension ? { entryFileNames: (c) => (c.name === "background" ? "background.js" : "assets/[name]-[hash].js") } : {},
      },
    },
    server: { port: isDesign ? 5174 : 5173 },
  };
});
