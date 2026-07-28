import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The gateway is the single source of truth; the seller app never holds state
// of its own. Everything under these three paths is proxied to it in dev.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": { target: "http://localhost:3000", changeOrigin: true },
      "/gateway": { target: "http://localhost:3000", changeOrigin: true },
      "/events": { target: "http://localhost:3000", changeOrigin: true },
    },
  },
});
