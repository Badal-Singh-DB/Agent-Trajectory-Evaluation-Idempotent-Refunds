import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const api = "http://127.0.0.1:" + (process.env.TRAJECTORY_API_PORT || "8010");

export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    proxy: { "/api": api },
  },
  preview: {
    host: "127.0.0.1",
    proxy: { "/api": api },
  },
});
