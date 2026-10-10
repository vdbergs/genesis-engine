/**
 * A Headroom outage (issue #524): cloud calls fail closed and send nothing, Ollama calls
 * still go direct, and while Headroom is healthy every cloud request uses the proxy address.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import type { CompressionConfig, LocalConfig } from '../config/types.js';
import { HeadroomGate } from './headroom-gate.js';
import { createProvider, type RegistryConfig } from './registry.js';
import { ProviderError } from './types.js';

interface Stub {
  server: Server;
  url: string;
  urls: string[];
}

async function startStub(respond: (url: string) => unknown): Promise<Stub> {
  const urls: string[] = [];
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      urls.push(`${req.method} ${req.url}`);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(respond(req.url ?? '')));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, urls };
}

describe('Headroom outage', () => {
  let proxy: Stub;
  let ollama: Stub;
  let fetchSpy: MockInstance<typeof fetch>;
  let compression: CompressionConfig;
  let local: LocalConfig;
  const config: RegistryConfig = {
    models: {
      cloud: { provider: 'opencode', id: 'cloud-model' },
      laya: { provider: 'ollama', id: 'laya-model', num_ctx: 4096 },
    },
  };

  const gateFor = (healthy: boolean) =>
    new HeadroomGate({
      proxyUrl: proxy.url,
      check: async () => healthy,
      sleep: async () => undefined,
      attempts: 2,
    });
  const fetched = () => fetchSpy.mock.calls.map(([input]) => String(input));

  beforeEach(async () => {
    vi.stubEnv('OPENCODE_API_KEY', 'test-key');
    proxy = await startStub(() => ({ parts: [{ type: 'text', text: 'cloud ok' }], stop_reason: 'stop' }));
    ollama = await startStub(() => ({ message: { content: 'local ok' }, done: true }));
    compression = { proxy: proxy.url, route: 'all', output_shaper: false, on_proxy_down: 'restart_then_pause' };
    local = { ollama: ollama.url };
    fetchSpy = vi.spyOn(globalThis, 'fetch');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await Promise.all(
      [proxy, ollama].map((stub) => new Promise<void>((resolve) => stub.server.close(() => resolve()))),
    );
  });

  it('fails a cloud call closed and sends no request while Headroom is down', async () => {
    const provider = createProvider('cloud', config, {}, { gate: gateFor(false), compression, local });
    const error = await provider
      .complete({ model: 'cloud', prompt: 'hi', caller: 'engineer' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).code).toBe('ProxyUnavailable');
    expect((error as ProviderError).message).toMatch(/Headroom unavailable/);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(proxy.urls).toHaveLength(0);
    expect(ollama.urls).toHaveLength(0);
  });

  it('sends an Ollama call straight to Ollama while Headroom is down', async () => {
    const provider = createProvider('laya', config, {}, { gate: gateFor(false), compression, local });
    const response = await provider.complete({ model: 'laya', prompt: 'hi', caller: 'laya' });
    expect(response.text).toBe('local ok');
    expect(ollama.urls).toEqual(['POST /api/chat']);
    expect(proxy.urls).toHaveLength(0);
    expect(fetched()).toHaveLength(1);
    expect(fetched().every((url) => url.startsWith(ollama.url))).toBe(true);
  });

  it('sends every cloud request to the proxy address while Headroom is healthy', async () => {
    const provider = createProvider('cloud', config, {}, { gate: gateFor(true), compression, local });
    for (const caller of ['ceo', 'engineer', 'reviewer']) {
      const response = await provider.complete({ model: 'cloud', prompt: 'hi', caller });
      expect(response.text).toBe('cloud ok');
    }
    expect(fetched()).toHaveLength(3);
    expect(fetched().every((url) => url.startsWith(proxy.url))).toBe(true);
    expect(proxy.urls).toHaveLength(3);
    expect(ollama.urls).toHaveLength(0);
  });
});
