#!/usr/bin/env bun
/**
 * cd と sandbox.excludedCommands のコマンドを同じ Bash 呼び出しに書いたら止める PreToolUse フック（matcher = "Bash"）。
 *
 * Disable: ENABLE_CD_EXCLUDED_GUARD=0
 * 常に exit 0（fail open）。
 */

import { readFile } from 'node:fs/promises';
import process from 'node:process';
import { text } from 'node:stream/consumers';
import { URL } from 'node:url';

export type Blocked = { cd: string; excluded: string };

// ホームからではなくこのファイルから辿るのは、リポジトリのままテストしても
// chezmoi の展開先で動かしても、同じ設定を読めるようにするため
const SETTINGS = new URL('../settings.json', import.meta.url);

const DIRECTORY_COMMANDS = new Set(['cd', 'pushd', 'popd']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function loadExcludedCommands(): Promise<string[]> {
  const settings: unknown = JSON.parse(await readFile(SETTINGS, 'utf8'));
  if (!isRecord(settings) || !isRecord(settings['sandbox'])) return [];
  const excluded = settings['sandbox']['excludedCommands'];
  return Array.isArray(excluded)
    ? excluded.filter((pattern) => typeof pattern === 'string')
    : [];
}

export function splitCommands(command: string): string[] {
  const commands: string[] = [];
  let current = '';
  let quote: string | null = null;
  for (let i = 0; i < command.length; i += 1) {
    const char = command[i] ?? '';
    if (quote) {
      current += char;
      if (char === '\\' && quote === '"') {
        current += command[i + 1] ?? '';
        i += 1;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (char === ';' || char === '\n' || char === '|' || char === '&') {
      if (char === command[i + 1] && (char === '|' || char === '&')) i += 1;
      commands.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  commands.push(current);
  return commands.map((part) => part.trim()).filter((part) => part !== '');
}

function matchesPattern(command: string, pattern: string): boolean {
  if (!pattern.endsWith(' *')) return command === pattern;
  const prefix = pattern.slice(0, -2);
  return command === prefix || command.startsWith(`${prefix} `);
}

export function findBlocked(
  command: string,
  excludedCommands: string[],
): Blocked | null {
  const commands = splitCommands(command);
  const cd = commands.find((part) =>
    DIRECTORY_COMMANDS.has(part.split(/\s+/u)[0] ?? ''),
  );
  if (!cd) return null;
  const excluded = commands.find((part) =>
    excludedCommands.some((pattern) => matchesPattern(part, pattern)),
  );
  return excluded ? { cd, excluded } : null;
}

export function denyReason({ cd, excluded }: Blocked): string {
  return [
    `\`${cd}\` と \`${excluded}\` が同じ Bash 呼び出しにあります。`,
    'cd・pushd・popd を含む呼び出しは丸ごとサンドボックスの中で動くので、sandbox.excludedCommands が効かず、gh は TLS の検証で、git commit は署名で失敗します。',
    'cd は先に別の Bash 呼び出しで実行し（作業ディレクトリは次の呼び出しに引き継がれます）、この呼び出しからは外してください。',
  ].join('\n');
}

function commandOf(raw: string): string {
  const value: unknown = raw.trim() ? JSON.parse(raw) : {};
  if (!isRecord(value) || !isRecord(value['tool_input'])) return '';
  const { command } = value['tool_input'];
  return typeof command === 'string' ? command : '';
}

async function main(): Promise<void> {
  if (process.env['ENABLE_CD_EXCLUDED_GUARD'] === '0') return;
  const command = commandOf(await text(process.stdin));
  if (!command) return;
  const blocked = findBlocked(command, await loadExcludedCommands());
  if (!blocked) return;
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: denyReason(blocked),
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
