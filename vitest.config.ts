import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  // Keep test artifacts local when dependencies are a read-only/shared symlink.
  cacheDir: ".cache/vite",
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    environment: "node",
  },
});
