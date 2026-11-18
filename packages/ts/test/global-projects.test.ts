import { describe, expect, it } from 'bun:test';
import { HubflyApiError, HubflyClient, isGlobalProjectId } from '../src/index.js';

interface Recorded {
  method: string;
  url: URL;
  body: unknown;
}

function fakeClient(status = 200, payload: unknown = { ok: true, data: {}, meta: { requestId: 'req_1', timestamp: 't' } }) {
  const requests: Recorded[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const raw = typeof init?.body === 'string' ? init.body : '';
    requests.push({ method: init?.method ?? 'GET', url: new URL(String(input)), body: raw ? JSON.parse(raw) : undefined });
    return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { client: new HubflyClient({ token: 't', baseUrl: 'https://api.example.test', fetch: fetchImpl }), requests };
}

const G = 'gpj_1';
const BASE = `/api/v1/global-projects/${G}`;

describe('client.globalProjects', () => {
  const cases: Array<[string, (c: HubflyClient) => Promise<unknown>, string, string, Record<string, string>, unknown]> = [
    ['list', (c) => c.globalProjects.list(), 'GET', '/api/v1/global-projects', {}, undefined],
    ['list organization', (c) => c.globalProjects.list({ organizationId: 'org_1' }), 'GET', '/api/v1/global-projects', { organizationId: 'org_1' }, undefined],
    ['get', (c) => c.globalProjects.get(G), 'GET', BASE, {}, undefined],
    ['create', (c) => c.globalProjects.create({ name: 'shop', organizationId: 'org_1', budget: '50.00' }), 'POST', '/api/v1/global-projects/create', {}, { name: 'shop', organizationId: 'org_1', budget: '50.00' }],
    ['update', (c) => c.globalProjects.update(G, { name: 'shop-2', groupId: null }), 'PUT', `${BASE}/update`, {}, { name: 'shop-2', groupId: null }],
    ['delete', (c) => c.globalProjects.delete(G), 'DELETE', `${BASE}/delete`, {}, undefined],
    ['ensureChild cell', (c) => c.globalProjects.ensureChild(G, { type: 'cell', regionId: 'eu1' }), 'POST', `${BASE}/children/ensure`, {}, { type: 'cell', regionId: 'eu1' }],
    ['ensureChild managed', (c) => c.globalProjects.ensureChild(G, { type: 'managed', managedService: 'database' }), 'POST', `${BASE}/children/ensure`, {}, { type: 'managed', managedService: 'database' }],
    ['billing', (c) => c.globalProjects.billing(G), 'GET', `${BASE}/billing`, {}, undefined],
    ['graph', (c) => c.globalProjects.graph(G), 'GET', `${BASE}/graph`, {}, undefined],
    ['live', (c) => c.globalProjects.live(G), 'GET', `${BASE}/live`, {}, undefined],
  ];

  it.each(cases)('%s', async (_name, call, method, path, query, body) => {
    const { client, requests } = fakeClient();
    await call(client);
    expect(requests).toHaveLength(1);
    const r = requests[0]!;
    expect(r.method).toBe(method);
    expect(r.url.pathname).toBe(path);
    expect(Object.fromEntries(r.url.searchParams)).toEqual(query);
    expect(r.body).toEqual(body);
  });

  it('escapes the global project id in the path', async () => {
    const { client, requests } = fakeClient();
    await client.globalProjects.get('gpj_a/b');
    expect(requests[0]!.url.pathname).toBe('/api/v1/global-projects/gpj_a%2Fb');
  });

  it('returns the ensured child', async () => {
    const { client } = fakeClient(200, {
      ok: true,
      data: { projectId: 'prj_9', type: 'cell', regionId: 'eu1', created: true },
      meta: { requestId: 'r', timestamp: 't' },
    });
    const res = await client.globalProjects.ensureChild(G, { type: 'cell', regionId: 'eu1' });
    expect(res.data).toEqual({ projectId: 'prj_9', type: 'cell', regionId: 'eu1', created: true });
  });

  it('exposes GLOBAL_PROJECTS_UNAVAILABLE and GLOBAL_PROJECT_NOT_EMPTY codes', async () => {
    const unavailable = fakeClient(404, { ok: false, error: { code: 'GLOBAL_PROJECTS_UNAVAILABLE', message: 'Not available' }, meta: { requestId: 'r', timestamp: 't' } });
    const err1 = (await unavailable.client.globalProjects.list().catch((e: unknown) => e)) as HubflyApiError;
    expect(err1).toBeInstanceOf(HubflyApiError);
    expect(err1.statusCode).toBe(404);
    expect(err1.code).toBe('GLOBAL_PROJECTS_UNAVAILABLE');

    const notEmpty = fakeClient(409, { ok: false, error: { code: 'GLOBAL_PROJECT_NOT_EMPTY', message: 'Remove resources first' }, meta: { requestId: 'r', timestamp: 't' } });
    const err2 = (await notEmpty.client.globalProjects.delete(G).catch((e: unknown) => e)) as HubflyApiError;
    expect(err2.statusCode).toBe(409);
    expect(err2.code).toBe('GLOBAL_PROJECT_NOT_EMPTY');
  });

  it('recognizes global project ids', () => {
    expect(isGlobalProjectId('gpj_123')).toBe(true);
    expect(isGlobalProjectId('prj_123')).toBe(false);
    expect(isGlobalProjectId(undefined)).toBe(false);
  });
});
