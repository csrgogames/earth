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
    // Babylon is one large vendor chunk (~6 MB minified, mostly engine code
    // we do not use page-by-page). Splitting it lets returning web visitors
    // keep the vendor cache across small app updates; the APK ships both.
    chunkSizeWarningLimit: 7000,
    rollupOptions: {
      output: {
        manualChunks: {
          babylon: ["@babylonjs/core"],
        },
      },
    },
  },
});
