import { describe, expect, it } from 'vitest';
import { FixtureConfigApi, ServerConfigApi, type ConfigStorage } from './config-api';
import { fixtureConfig } from './config-fixture';
import { diffConfig, formatValue, toPatch } from './config-diff';

function memoryStorage(): ConfigStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
  };
}

describe('diffConfig and toPatch', () => {
  it('finds leaf changes and nests them into a patch', () => {
    const before = fixtureConfig();
    const after = structuredClone(before);
    after.roles.worker.model = 'sonnet';
    after.usage.weekly_limit_default = 0.6;
    after.factories = { 'owner/repo': { tier: 'gold' } };
    const changes = diffConfig(before, after);
    expect(changes.map((c) => c.path.join('.'))).toEqual([
      'roles.worker.model',
      'usage.weekly_limit_default',
      'factories.owner/repo.tier',
    ]);
    expect(toPatch(changes)).toEqual({
      roles: { worker: { model: 'sonnet' } },
      usage: { weekly_limit_default: 0.6 },
      factories: { 'owner/repo': { tier: 'gold' } },
    });
  });

  it('turns a removed key into null and replaces arrays whole', () => {
    const before = fixtureConfig();
    const after = structuredClone(before);
    delete after.tiers.gold.start_rung;
    after.usage.weekly_alerts = [0.2, 0.3];
    expect(toPatch(diffConfig(before, after))).toEqual({
      tiers: { gold: { start_rung: null } },
      usage: { weekly_alerts: [0.2, 0.3] },
    });
  });

  it('reports nothing when nothing changed', () => {
    expect(diffConfig(fixtureConfig(), fixtureConfig())).toEqual([]);
  });

  it('formats usage fractions as percentages and other numbers as they are', () => {
    expect(formatValue(0.6, ['usage', 'weekly_limit_default'])).toBe('60%');
    expect(formatValue(1, ['escalation', '0', 'max_rounds'])).toBe('1');
    expect(formatValue(undefined)).toBe('(not set)');
    expect(formatValue('sonnet')).toBe('sonnet');
  });
});

describe('FixtureConfigApi', () => {
  it('saves a valid change and keeps it across a reload', async () => {
    const storage = memoryStorage();
    const api = new FixtureConfigApi(storage);
    const saved = await api.saveConfig({
      changes: { factories: { 'owner/busy-repo': { tier: 'gold' } } },
    });
    expect(saved).toMatchObject({ ok: true, applied: ['factories'], restartRequired: [] });

    const reloaded = await new FixtureConfigApi(storage).getConfig();
    expect(reloaded.config.factories?.['owner/busy-repo']?.tier).toBe('gold');
  });

  it('refuses guardrail breaks with the reason and changes nothing', async () => {
    const api = new FixtureConfigApi(memoryStorage());
    const result = await api.saveConfig({ changes: { tiers: { bronze: { max_rung: 'opus' } } } });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors[0]).toMatchObject({ path: 'tiers.bronze.max_rung', kind: 'guardrail' });
    expect((await api.getConfig()).config.tiers.bronze.max_rung).toBe('sonnet');
  });

  it('refuses a weekly limit above the plan unless explicitly raised', async () => {
    const api = new FixtureConfigApi(memoryStorage());
    const changes = { usage: { weekly_limit_default: 0.7 } };
    expect((await api.saveConfig({ changes })).ok).toBe(false);
    expect((await api.saveConfig({ changes, explicitRaise: true })).ok).toBe(true);
  });

  it('reports unknown models and out-of-range fractions as field errors', async () => {
    const api = new FixtureConfigApi(memoryStorage());
    const result = await api.saveConfig({
      changes: { roles: { worker: { model: 'nonesuch' } }, usage: { five_hour_pause: 'abc' } },
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.map((e) => e.path).sort()).toEqual([
      'roles.worker.model',
      'usage.five_hour_pause',
    ]);
  });

  it('starts from the fixture when storage holds garbage', async () => {
    const storage = memoryStorage();
    storage.setItem('genesis.fixture-config', '{nope');
    expect((await new FixtureConfigApi(storage).getConfig()).config.roles.worker.model).toBe(
      'haiku',
    );
  });
});

describe('ServerConfigApi', () => {
  const respond = (status: number, body: unknown): typeof fetch =>
    (() => Promise.resolve(new Response(JSON.stringify(body), { status }))) as typeof fetch;

  it('reads the config from /api/config', async () => {
    let seen = '';
    const fetchImpl = ((url: string) => {
      seen = url;
      return Promise.resolve(new Response(JSON.stringify({ config: fixtureConfig() })));
    }) as unknown as typeof fetch;
    await new ServerConfigApi({ baseUrl: 'http://127.0.0.1:8790/', fetch: fetchImpl }).getConfig();
    expect(seen).toBe('http://127.0.0.1:8790/api/config');
  });

  it('PUTs the patch as JSON and returns field errors from a 400', async () => {
    let init: RequestInit | undefined;
    const errors = [{ path: 'roles.worker.effort', message: 'too high', kind: 'guardrail' }];
    const fetchImpl = ((_url: string, i?: RequestInit) => {
      init = i;
      return Promise.resolve(new Response(JSON.stringify({ ok: false, errors }), { status: 400 }));
    }) as unknown as typeof fetch;
    const api = new ServerConfigApi({ fetch: fetchImpl });
    const result = await api.saveConfig({ changes: { roles: { worker: { effort: 'high' } } } });
    expect(init?.method).toBe('PUT');
    expect(JSON.parse(init!.body as string)).toEqual({
      changes: { roles: { worker: { effort: 'high' } } },
    });
    expect(result).toEqual({ ok: false, errors });
  });

  it('turns a 403 into a readable error and a load failure into a rejection', async () => {
    const forbidden = new ServerConfigApi({ fetch: respond(403, { error: 'Origin not allowed' }) });
    expect(await forbidden.saveConfig({ changes: {} })).toEqual({
      ok: false,
      errors: [{ path: '', message: 'Origin not allowed', kind: 'validation' }],
    });
    await expect(new ServerConfigApi({ fetch: respond(500, {}) }).getConfig()).rejects.toThrow(
      'HTTP 500',
    );
  });
});
