/**
 * Copies the Go implementation's test vectors (hubfly-vpn/testdata/vectors) into test/vectors,
 * byte for byte; `--check` only compares and fails when a copy is stale. VECTORS_DIR overrides
 * the source directory.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const VECTOR_FILES = ['hfpq.json', 'certs.json', 'streams.json', 'canonical.json'];
const here = join(import.meta.dir, '..');
const src = process.env.VECTORS_DIR ?? join(here, '..', '..', '..', 'hubfly-vpn', 'testdata', 'vectors');
const dst = join(here, 'test', 'vectors');
const check = process.argv.includes('--check');

if (!existsSync(src)) {
  console.error(`no vectors at ${src}`);
  process.exit(check ? 0 : 1);
}
let stale = 0;
for (const f of VECTOR_FILES) {
  const a = readFileSync(join(src, f));
  const b = existsSync(join(dst, f)) ? readFileSync(join(dst, f)) : null;
  if (b && Buffer.compare(a, b) === 0) continue;
  stale++;
  if (check) console.error(`stale: test/vectors/${f}`);
  else writeFileSync(join(dst, f), a);
}
if (check && stale) process.exit(1);
console.log(check ? 'vectors in sync' : `copied ${stale} file(s)`);
