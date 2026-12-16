import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const target = `http://127.0.0.1:${process.env.ATAC_PORT ?? 7420}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: true,
    allowedHosts: true,
    proxy: { "/api": { target }, "/auth": { target }, "/ws": { target, ws: true } },
  },
});
