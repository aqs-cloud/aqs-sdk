/**
 * Size budget: the `.` entry with its noble fallbacks (ML-KEM-1024, ML-DSA-65, X25519, Ed25519,
 * SHA-2, HKDF, ChaCha20-Poly1305), minified and gzipped, must stay within 56 KiB, and must not
 * pull in node: builtins (edge runtimes).
 */
import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const LIMIT = 56 * 1024;
const root = join(import.meta.dir, '..');

test(`client is <= ${LIMIT} bytes min+gzip and has no node: imports`, async () => {
  const res = await Bun.build({ entrypoints: [join(root, 'src/index.ts')], minify: true, format: 'esm', target: 'browser' });
  if (!res.success) throw new AggregateError(res.logs, 'build failed');
  const code = await res.outputs[0].text();
  const gzip = Bun.gzipSync(new TextEncoder().encode(code), { level: 9 }).length;
  console.log(`@hubfly/vpn: ${code.length} B minified, ${gzip} B min+gzip (limit ${LIMIT})`);
  expect(gzip).toBeLessThanOrEqual(LIMIT);
  expect(code).not.toMatch(/from\s*["']node:/);
});

test('only src/node.ts imports node: builtins', () => {
  for (const f of readdirSync(join(root, 'src'))) {
    if (f === 'node.ts') continue;
    expect({ f, node: /from '(node:|net|http|stream)'/.test(readFileSync(join(root, 'src', f), 'utf8')) }).toEqual({ f, node: false });
  }
});
