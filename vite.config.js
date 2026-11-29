import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: path.resolve(here, "client"),
  plugins: [react()],
  build: { outDir: path.resolve(here, "dist"), emptyOutDir: true },
  server: {
    // In dev the frontend calls "/api" and Vite forwards it to the Express server.
    proxy: {
      "/api": {
        target: process.env.VITE_DEV_API_TARGET || "http://localhost:4000",
        changeOrigin: true,
      },
    },
  },
});
