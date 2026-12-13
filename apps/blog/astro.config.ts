import { defineConfig } from "astro/config";

// Public Engineering Blog, served by the UI server under /blog/.
export default defineConfig({
  site: "https://heyhey.dev",
  base: "/blog",
  output: "static",
  build: { format: "directory" },
  trailingSlash: "always",
});
