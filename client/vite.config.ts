import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Loopback only: the client must never be served on 0.0.0.0.
const host = '127.0.0.1';
const port = Number(process.env.PORT) || 5173;

export default defineConfig({
  resolve: {
    alias: {
      // World-state types are shared with the orchestrator (src/world/types.ts)
      // and imported here with `import type` only.
      '@world': fileURLToPath(new URL('../src/world', import.meta.url)),
      // Config wire types and the pure guardrail checks (no Node imports) are shared the same way.
      '@config': fileURLToPath(new URL('../src/config', import.meta.url)),
      // The escalation ladder is pure logic with no Node imports, so the browser can use it too.
      '@escalation': fileURLToPath(new URL('../src/escalation', import.meta.url)),
    },
  },
  server: { host, port, strictPort: true },
  preview: { host, port, strictPort: true },
  // three.js alone is ~540 kB minified; warn only if we grow well past it.
  build: { chunkSizeWarningLimit: 800 },
  test: {
    include: ['src/**/*.test.ts'],
  },
});
