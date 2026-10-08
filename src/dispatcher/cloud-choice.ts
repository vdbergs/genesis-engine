/** The cloud model picks one of a few options: the live fallback and spot-check reference for routing and pass/fail. */

import type { ModelClientSettings } from '../providers/client-factory.js';
import { ProviderError } from '../providers/types.js';

export function createCloudChoice(
  client: ModelClientSettings,
  model: string,
  timeoutMs: number,
): (question: string, options: string[]) => Promise<string> {
  return async (question, options) => {
    const response = await fetch(`${client.baseUrl.replace(/\/+$/, '')}/v1/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'anthropic-version': '2023-06-01', ...client.headers('laya-live') },
      body: JSON.stringify({
        model,
        max_tokens: 20,
        messages: [{ role: 'user', content: `${question}\n\nAnswer with exactly one of: ${options.join(', ')}. No other text.` }],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new ProviderError('ProviderError', `Cloud choice returned ${response.status}`);
    const body = (await response.json()) as { content?: { type?: string; text?: string }[] };
    const text = (body.content ?? []).filter((block) => block.type === 'text').map((block) => block.text ?? '').join('');
    const answer = text.trim().toLowerCase();
    const chosen = options.find((option) => option.toLowerCase() === answer);
    if (!chosen) throw new ProviderError('ProviderError', 'Cloud choice is outside the options');
    return chosen;
  };
}
