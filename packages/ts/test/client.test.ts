import { describe, expect, it } from 'bun:test';
import { AqsClient } from '../src/index.js';

describe('AqsClient', () => {
  it('should initialize with custom options and expose all modules', () => {
    const client = new AqsClient({
      token: 'test-token',
      baseUrl: 'http://localhost:8787',
    });

    expect(client.baseUrl).toBe('http://localhost:8787');
    expect(client.auth).toBeDefined();
    expect(client.projects).toBeDefined();
    expect(client.projects.containers).toBeDefined();
    expect(client.projects.loadBalancers).toBeDefined();
    expect(client.projects.network).toBeDefined();
    expect(client.projects.ports).toBeDefined();
    expect(client.projects.registry).toBeDefined();
    expect(client.projects.subdomains).toBeDefined();
    expect(client.projects.team).toBeDefined();
    expect(client.projects.tunnels).toBeDefined();
    expect(client.projects.volumes).toBeDefined();
    expect(client.projects.webhooks).toBeDefined();
    expect(client.projects.hibernation).toBeDefined();
    expect(client.organizations).toBeDefined();
    expect(client.domains).toBeDefined();
    expect(client.gpu).toBeDefined();
    expect(client.billing).toBeDefined();
    expect(client.system).toBeDefined();
    expect(client.regions).toBeDefined();
    expect(client.templates).toBeDefined();
  });

  it('reads the base URL from AQS_API_URL when baseUrl is not given', () => {
    const saved = process.env.AQS_API_URL;
    process.env.AQS_API_URL = 'http://127.0.0.1:9999/';
    try {
      expect(new AqsClient({ token: 't' }).baseUrl).toBe('http://127.0.0.1:9999');
      expect(new AqsClient({ token: 't', baseUrl: 'http://x.test' }).baseUrl).toBe('http://x.test');
    } finally {
      if (saved === undefined) delete process.env.AQS_API_URL;
      else process.env.AQS_API_URL = saved;
    }
    const savedNow = process.env.AQS_API_URL;
    delete process.env.AQS_API_URL;
    expect(new AqsClient({ token: 't' }).baseUrl).toBe('https://api.aqscloud.online');
    if (savedNow !== undefined) process.env.AQS_API_URL = savedNow;
  });

  it('sends AQS headers and maps project create to the API body', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchMock = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ ok: true, data: { id: 'prj_1' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;
    const client = new AqsClient({ token: 't', baseUrl: 'http://x.test', subaccountId: 'sub_1', fetch: fetchMock });
    await client.projects.create({ name: 'p', region: 'reg_kgl1' });
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers['X-AQS-Subaccount']).toBe('sub_1');
    expect(Object.keys(headers).some((k) => / /.test(k))).toBe(false);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ name: 'p', type: 'cell', regionId: 'reg_kgl1' });
  });
});
