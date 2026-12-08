import { describe, expect, it } from 'bun:test';
import { AqsApiError, AqsClient } from '../src/index.js';

// Methods that used to call routes the engine does not have. Each must hit
// the engine's real method + path (aqscloud-dashboard/engine/src/api).
describe('engine routes', () => {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  let reply: unknown = {};
  const client = new AqsClient({
    token: 'test-token',
    baseUrl: 'http://localhost:8787',
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      calls.push({
        method: init?.method ?? 'GET',
        path: url.pathname,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      return new Response(
        JSON.stringify({ ok: true, data: reply, meta: { requestId: 'r', timestamp: '' } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch,
  });
  const run = async <T>(data: unknown, call: () => Promise<T>) => {
    calls.length = 0;
    reply = data;
    return call();
  };

  it('projects.updateEnv posts envVars to /env/update', async () => {
    const res = await run({ success: true, count: 2, redeployed: 1 }, () =>
      client.projects.updateEnv('p1', [
        { key: 'A', value: '1' },
        { id: 'e2', key: 'B', value: 's', isSecret: true },
      ]),
    );
    expect(calls).toEqual([
      {
        method: 'POST',
        path: '/api/v1/projects/p1/env/update',
        body: {
          envVars: [
            { key: 'A', value: '1', isSecret: false },
            { id: 'e2', key: 'B', value: 's', isSecret: true },
          ],
        },
      },
    ]);
    expect(res.data.redeployed).toBe(1);
  });

  it('volumes.list reads volumes from the project details', async () => {
    const volume = { id: 'v1', name: 'data', sizeGb: '10', status: 'available' };
    const res = await run({ id: 'p1', volumes: [volume] }, () => client.projects.volumes.list('p1'));
    expect(calls.map((c) => [c.method, c.path])).toEqual([['GET', '/api/v1/projects/p1']]);
    expect(res.data).toEqual([volume] as never);
    const short = await run({ id: 'p1', volumes: [volume] }, () => client.projects.listVolumes('p1'));
    expect(short.data).toHaveLength(1);
  });

  it('containers create/delete/restart', async () => {
    await run({}, () => client.projects.containers.create({ projectId: 'p1', name: 'web', image: 'nginx:alpine' }));
    expect(calls.map((c) => [c.method, c.path])).toEqual([['POST', '/api/v1/projects/p1/containers/create']]);
    await run({}, () => client.projects.containers.delete('p1', 'c1'));
    expect(calls).toEqual([{ method: 'DELETE', path: '/api/v1/projects/p1/containers/c1/remove', body: undefined }]);
    await run({ status: 'running' }, () => client.projects.containers.restart('p1', 'c1'));
    expect(calls).toEqual([
      { method: 'POST', path: '/api/v1/projects/p1/containers/c1/control', body: { action: 'restart' } },
    ]);
  });

  it('system.getHealth calls /system/health', async () => {
    await run({ status: 'healthy' }, () => client.system.getHealth());
    expect(calls.map((c) => [c.method, c.path])).toEqual([['GET', '/api/v1/system/health']]);
  });

  it('gpu.list reads instances from the project GPU panel', async () => {
    const res = await run({ projectId: 'p1', instances: [{ id: 'g1' }] }, () => client.gpu.list('p1'));
    expect(calls.map((c) => [c.method, c.path])).toEqual([['GET', '/api/v1/projects/p1/gpu']]);
    expect(res.data.map((g) => g.id)).toEqual(['g1']);
  });

  it('organizations create/get/listMembers', async () => {
    await run({ id: 'o1' }, () => client.organizations.create('Acme', { type: 'company' }));
    expect(calls).toEqual([
      { method: 'POST', path: '/api/v1/organizations/create', body: { name: 'Acme', type: 'company' } },
    ]);

    const orgs = [{ id: 'o1', name: 'Acme' }, { id: 'o2', name: 'Beta' }];
    const got = await run(orgs, () => client.organizations.get('o2'));
    expect(calls.map((c) => [c.method, c.path])).toEqual([['GET', '/api/v1/organizations']]);
    expect(got.data.name).toBe('Beta');
    await expect(run(orgs, () => client.organizations.get('nope'))).rejects.toBeInstanceOf(AqsApiError);

    const members = await run({ members: [{ userId: 'u1', email: 'a@example.com', role: 'owner' }] }, () =>
      client.organizations.listMembers('o1'),
    );
    expect(calls.map((c) => [c.method, c.path])).toEqual([['GET', '/api/v1/organizations/o1/team']]);
    expect(members.data[0]).toMatchObject({ id: 'u1', userId: 'u1' });
  });
});
