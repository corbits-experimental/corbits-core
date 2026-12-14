# Corbits Core Proposal

The Corbits Core RFC as a Fumadocs site (TanStack Start, Vite).

- `bun run rfc:dev` from the root serves it at http://localhost:4321/docs.
- `bun run rfc:build` prerenders every page into `rfc/dist/client`, a static site.
- `bun run --cwd rfc typecheck` checks the site's TypeScript.

Pages are MDX in `content/docs/`; each folder's `meta.json` sets the sidebar order.
MDX pages can use `mermaid` code fences and `<Flow>` (see `src/components/flow.tsx`).
