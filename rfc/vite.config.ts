import { glob } from "node:fs/promises";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { getSlugs } from "fumadocs-core/source";
import { fumadocsMdx } from "fumadocs-mdx/vite";
import { defineConfig } from "vite";

// Every page is prerendered, including the ones no sidebar link reaches
// (kitchen-sink), so the build output is a static site.
const pages = [{ path: "/api/search" }, { path: "/404" }];
for await (const entry of glob("**/*.mdx", { cwd: "content/docs" })) {
  pages.push({ path: ["/docs", ...getSlugs(entry)].join("/") });
}

export default defineConfig({
  server: { port: 4321 },
  plugins: [
    fumadocsMdx(),
    tailwindcss(),
    tanstackStart({
      prerender: {
        enabled: true,
        crawlLinks: true,
        failOnError: true,
        // A page is written as `docs/workflows.html`, which a static host
        // serves at `/docs/workflows`, the form every link uses. Written as
        // `docs/workflows/index.html` it would redirect to a trailing slash.
        autoSubfolderIndex: false,
      },
      pages,
    }),
    react(),
  ],
  resolve: { tsconfigPaths: true },
});
