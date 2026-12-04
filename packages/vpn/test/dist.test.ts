/** Smoke test of the built package (`bun run build` first; skipped without dist/): both entries load in Node. */
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dir, '..');
const built = existsSync(join(root, 'dist', 'index.js')) && existsSync(join(root, 'dist', 'node.js'));
const node = spawnSync('node', ['--version']).status === 0;

test.skipIf(!built || !node)('ESM entries load in Node and expose the API', () => {
  const r = spawnSync(
    'node',
    [
      '--no-warnings',
      '--input-type=module',
      '-e',
      `import { connect, VERSION, VpnError, cryptoBackends } from '@hubfly/vpn';
import { createSocket, createAgent, VpnNodeSocket } from '@hubfly/vpn/node';
const b = await cryptoBackends();
console.log(JSON.stringify({ VERSION, connect: typeof connect, err: new VpnError('closed', 'x').code, agent: typeof createAgent, sock: typeof createSocket, cls: typeof VpnNodeSocket, sha: b.sha }));`,
    ],
    { cwd: root, encoding: 'utf8', timeout: 30_000 },
  );
  if (r.status !== 0) throw new Error(r.stderr);
  expect(JSON.parse(r.stdout.trim())).toEqual({ VERSION: '0.1.0', connect: 'function', err: 'closed', agent: 'function', sock: 'function', cls: 'function', sha: 'webcrypto' });
});
