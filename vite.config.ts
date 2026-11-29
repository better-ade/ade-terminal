import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { readFileSync } from "node:fs";

// The app version lives in tauri.conf.json (what the installers are stamped
// with); expose it to the UI so the terminal banner can't drift from it.
const appVersion = JSON.parse(
  readFileSync(new URL("./src-tauri/tauri.conf.json", import.meta.url), "utf8"),
).version as string;

const host = process.env.TAURI_DEV_HOST;

// ADE_PERF=1 (npm run perf:check, story LW1): also write the manifest and each
// chunk's module list, which scripts/perf/startupJs.ts reads. Off for the
// shipped build, so neither file goes into the installer.
const perf = process.env.ADE_PERF === "1";
function chunkModules(): Plugin {
  return {
    name: "ade-perf-chunk-modules",
    apply: "build",
    generateBundle(_options, bundle) {
      const modules: Record<string, string[]> = {};
      for (const [file, out] of Object.entries(bundle)) if (out.type === "chunk") modules[file] = out.moduleIds;
      this.emitFile({ type: "asset", fileName: ".vite/modules.json", source: JSON.stringify(modules) });
    },
  };
}

export default defineConfig(async () => ({
  plugins: [react(), tailwindcss(), ...(perf ? [chunkModules()] : [])],
  build: perf ? { manifest: true } : undefined,
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? { protocol: "ws", host, port: 1421 }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
}));
