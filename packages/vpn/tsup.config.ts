import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'src/index.ts', node: 'src/node.ts' },
  format: ['esm'],
  tsconfig: 'tsconfig.node.json',
  dts: true,
  splitting: false,
  sourcemap: true,
  clean: true,
  target: 'es2022',
  platform: 'neutral',
  // keep `node:` specifiers as written (Deno, Workers' nodejs_compat and Bun need the prefix)
  external: ['node:http', 'node:stream'],
  removeNodeProtocol: false,
  esbuildOptions(o) {
    o.mainFields = ['module', 'main'];
  },
});
