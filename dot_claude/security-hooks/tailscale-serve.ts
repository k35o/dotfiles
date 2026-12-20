#!/usr/bin/env bun
/**
 * tailscale serve を、ポート番号を tailnet に出す使い方と、状態の確認・止める操作だけに絞る PreToolUse フック（matcher = "Bash"）。
 *
 * Disable: ENABLE_TAILSCALE_SERVE_GUARD=0
 * 常に exit 0（fail open）。
 */

import process from 'node:process';
import { text } from 'node:stream/consumers';

import { scanCommands } from './sandbox-pitfalls.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAllowedServe(args: string[]): boolean {
  const [first, second, ...rest] = args;
  if (first === undefined) return true;
  if (second === undefined) {
    return ['reset', 'status', '--help', '-h'].includes(first);
  }
  if (rest.length > 0) return false;
  if (first === 'status') return second === '--json';
  if (first === '--bg') return /^\d{1,5}$/u.test(second);
  return /^--https=\d{1,5}$/u.test(first) && second === 'off';
}

export function findDisallowedServe(command: string): string | null {
  for (const { command: segment } of scanCommands(command)) {
    const [name, subcommand, ...args] = segment
      .replace(/\s+2>&1$/u, '')
      .split(/\s+/u);
    if (name !== 'tailscale' || subcommand !== 'serve') continue;
    if (!isAllowedServe(args)) return segment;
  }
  return null;
}

export function denyReason(serve: string): string {
  return [
    `\`${serve}\` は止めています。tailscale serve で通すのは次の使い方だけです。`,
    '- dev サーバーのポートを自分の tailnet に出す: `tailscale serve --bg <ポート番号>`',
    '- 状態を見る: `tailscale serve status`（`--json` も可）',
    '- 止める: `tailscale serve --https=443 off`、`tailscale serve reset`',
    'ディレクトリやファイル、ほかのホストへの中継、--tcp などは、dev サーバー以外のものを tailnet に出すので使いません。',
  ].join('\n');
}

function commandOf(raw: string): string {
  const value: unknown = raw.trim() ? JSON.parse(raw) : {};
  if (!isRecord(value) || !isRecord(value['tool_input'])) return '';
  const { command } = value['tool_input'];
  return typeof command === 'string' ? command : '';
}

async function main(): Promise<void> {
  if (process.env['ENABLE_TAILSCALE_SERVE_GUARD'] === '0') return;
  const command = commandOf(await text(process.stdin));
  if (!command) return;
  const serve = findDisallowedServe(command);
  if (!serve) return;
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: denyReason(serve),
      },
    }),
  );
}

if (import.meta.main) {
  try {
    await main();
  } catch {
    // fail open
  }
  process.exit(0);
}
