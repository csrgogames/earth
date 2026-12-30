import { defineConfig } from "vite";

// GitHub Pages serves this project site under /earth/ (repo name "earth"),
// so the default production base is /earth/. Local dev and the sandbox live
// preview override with VITE_BASE=/ to serve from the root. No asset URL in
// the app may hard-code a leading "/", use import.meta.env.BASE_URL.
const base = process.env.VITE_BASE ?? "/earth/";

const buildSha = process.env.GITHUB_SHA ?? process.env.VITE_BUILD_SHA ?? "dev";

export default defineConfig({
  base,
  define: {
    __BUILD_SHA__: JSON.stringify(buildSha),
    __APP_VERSION__: JSON.stringify(process.env.npm_package_version ?? "0.1.0"),
  },
  server: {
    host: "0.0.0.0",
    port: 5173,
    allowedHosts: true,
  },
  preview: {
    host: "0.0.0.0",
    port: 4173,
    strictPort: true,
    allowedHosts: true,
  },
  build: {
    sourcemap: false,
    chunkSizeWarningLimit: 1500,
  },
});
