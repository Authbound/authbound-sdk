import { defineConfig } from "tsup";

// One build for every entry point, with shared chunks, so that classes such
// as AuthboundClientError exist once per module format and `instanceof` holds
// across `@authbound/server` and its subpaths.
export default defineConfig({
  entry: {
    index: "src/index.ts",
    "next/index": "src/next/index.ts",
    "express/index": "src/express/index.ts",
    "hono/index": "src/hono/index.ts",
    edge: "src/edge.ts",
  },
  format: ["esm", "cjs"],
  splitting: true,
  // The CJS chunks are rewritten after bundling, which otherwise renames
  // classes with fields, such as ClaimsUnavailableError, to `_class`.
  keepNames: true,
  dts: true,
  clean: true,
  outDir: "dist",
  external: [
    "next",
    "next/server.js",
    "express",
    "hono",
    "hono/cookie",
    "@authbound/core",
    "jose",
  ],
});
