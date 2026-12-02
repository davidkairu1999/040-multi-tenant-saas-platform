import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [react()],
  server: { host: "127.0.0.1", port: 5040, strictPort: true, proxy: { "/api": "http://127.0.0.1:8040" } },
  test: {
    environment: "jsdom", setupFiles: ["./src/test-setup.ts"], include: ["src/**/*.test.{ts,tsx}"],
    coverage: { provider: "v8", reporter: ["text", "json-summary", "html"], include: ["src/**/*.{ts,tsx}"], exclude: ["src/main.tsx", "src/test-setup.ts", "src/vite-env.d.ts"] }
  }
});
