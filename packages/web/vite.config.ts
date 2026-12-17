import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };
const target = `http://127.0.0.1:${process.env.ATAC_PORT ?? 7420}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: { __ATAC_VERSION__: JSON.stringify(version) },
  server: {
    host: true,
    allowedHosts: true,
    proxy: { "/api": { target }, "/auth": { target }, "/ws": { target, ws: true } },
  },
});
