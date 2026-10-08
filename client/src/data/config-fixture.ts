import type { GenesisConfig } from '@config/types';

/** A copy of the shipped genesis.config.yaml for fixture mode, so the console runs with no server. */
export function fixtureConfig(): GenesisConfig {
  return {
    claude_auth: 'subscription',
    limits: { claude_max_effort: 'medium' },
    caps: {
      daily_tokens_per_factory: { claude: 500000, opencode: 300000 },
      max_concurrent_claude_sessions: 2,
    },
    compression: {
      proxy: 'http://127.0.0.1:8787',
      route: 'all',
      output_shaper: false,
      on_proxy_down: 'restart_then_pause',
    },
    local: { ollama: 'http://127.0.0.1:11434' },
    models: {
      opus: { provider: 'claude', id: 'claude-opus-5-5' },
      sonnet: { provider: 'claude', id: 'claude-sonnet-5-5' },
      haiku: { provider: 'claude', id: 'claude-haiku-4-5-20251001' },
      muse: { provider: 'opencode', id: 'opencode/muse-spark-1-3-contributor-free' },
      gemma: { provider: 'ollama', id: 'gemma4:12b', num_ctx: 65536 },
      qwen: { provider: 'ollama', id: 'qwen3.5:9b', num_ctx: 131072 },
      laya: { provider: 'local-systemone', id: 'laya' },
    },
    roles: {
      visual_app: { model: 'opus', effort: 'medium' },
      ceo_plan: { model: 'opus', effort: 'medium' },
      ceo_chat: { model: 'opus', effort: 'low' },
      dispatcher: { model: 'laya' },
      manager: { model: 'haiku' },
      worker: { model: 'haiku' },
      chores: { model: 'qwen' },
      small_edits: { model: 'gemma' },
      reviewer: { model: 'sonnet', effort: 'medium' },
      critic: { model: 'sonnet', effort: 'medium' },
      qa_report: { model: 'haiku' },
      summariser: { model: 'qwen' },
      chief_engineer: { model: 'opus', effort: 'medium' },
    },
    escalation: [
      { model: 'haiku', max_rounds: 3 },
      { model: 'sonnet', effort: 'medium', max_rounds: 2 },
      { model: 'opus', effort: 'medium', max_rounds: 2 },
      'needs_you',
    ],
    tiers: {
      bronze: {
        reviewer: { model: 'sonnet', effort: 'low' },
        critic: { model: 'sonnet', effort: 'low' },
        max_rung: 'sonnet',
      },
      silver: { critic: { model: 'sonnet', effort: 'medium' } },
      gold: {
        reviewer: { model: 'opus', effort: 'medium' },
        critic: { model: 'opus', effort: 'medium' },
        start_rung: 'opus',
      },
    },
    usage: {
      weekly_limit_default: 0.5,
      weekly_alerts: [0.3, 0.4, 0.45],
      raise_options: [0.6, 0.7, 0.8, 0.9, 0.99],
      alert_before_limit: 0.05,
      on_limit: 'graceful_stop',
      five_hour_pause: 0.8,
      non_claude_workers_on_stop: 'continue',
    },
    context: { compact_at: 0.7, clear_on_issue_done: true },
    tools: {
      command_timeout_ms: 30000,
      allowed_commands: ['test', 'lint', 'typecheck', 'build'],
      max_output_bytes: 100000,
    },
    dispatcher: { classifier: 'rules' },
  };
}
