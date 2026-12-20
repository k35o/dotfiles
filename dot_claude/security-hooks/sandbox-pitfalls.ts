#!/usr/bin/env bun
/**
 * サンドボックスの中で失敗する Bash の書き方を、実行する前に止める PreToolUse フック（matcher = "Bash"）。
 *
 * Disable: ENABLE_SANDBOX_PITFALLS_GUARD=0
 * 常に exit 0（fail open）。
 */

import { readFile } from 'node:fs/promises';
import process from 'node:process';
import { text } from 'node:stream/consumers';
import { URL } from 'node:url';

export type Syntax =
  | 'substitution'
  | 'process-substitution'
  | 'redirect'
  | 'subshell';

export type Segment = {
  text: string;
  command: string;
  syntax: Syntax[];
};

export type Pitfall =
  | { kind: 'diff-without-files'; diff: string }
  | {
      kind: 'stays-inside';
      excluded: string;
      others: string[];
      syntax: Syntax[];
    };

// ホームからではなくこのファイルから辿るのは、リポジトリのままテストしても
// chezmoi の展開先で動かしても、同じ設定を読めるようにするため
const SETTINGS = new URL('../settings.json', import.meta.url);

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

function readHeredocDelimiter(command: string, start: number): string {
  const rest = command.slice(start).replace(/^-?\s*/u, '');
  const quoted = /^(['"])(.*?)\1/u.exec(rest);
  if (quoted) return quoted[2] ?? '';
  return /^[^\s;&|<>()]+/u.exec(rest)?.[0] ?? '';
}

function skipHeredocBodies(
  command: string,
  newline: number,
  delimiters: string[],
): number {
  let position = newline;
  for (const delimiter of delimiters) {
    while (position < command.length) {
      const end = command.indexOf('\n', position + 1);
      const line = command.slice(position + 1, end === -1 ? undefined : end);
      position = end === -1 ? command.length : end;
      if (line.trim() === delimiter) break;
    }
  }
  return position;
}

function toSegment(raw: string, syntax: Set<Syntax>): Segment | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const command = trimmed.replace(/^[({]\s*/u, '').replace(/\s*[)}]$/u, '');
  if (command !== trimmed) syntax.add('subshell');
  return { text: trimmed, command, syntax: [...syntax] };
}

export function scanCommands(command: string): Segment[] {
  const segments: Segment[] = [];
  let current = '';
  let syntax = new Set<Syntax>();
  let quote: '"' | "'" | '`' | null = null;
  let depth = 0;
  let heredocs: string[] = [];

  const flush = (): void => {
    const segment = toSegment(current, syntax);
    if (segment) segments.push(segment);
    current = '';
    syntax = new Set();
  };

  for (let i = 0; i < command.length; i += 1) {
    const char = command[i] ?? '';
    const next = command[i + 1] ?? '';

    if (quote === "'") {
      current += char;
      if (char === "'") quote = null;
      continue;
    }
    if (quote === '"' || quote === '`') {
      current += char;
      if (char === '\\') {
        current += next;
        i += 1;
      } else if (char === quote) {
        quote = null;
      } else if (char === '$' && next === '(') {
        syntax.add('substitution');
      }
      continue;
    }

    if (char === '\\') {
      current += char + next;
      i += 1;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      if (char === '`') syntax.add('substitution');
      quote = char;
      current += char;
      continue;
    }
    if (next === '(' && (char === '$' || char === '<' || char === '>')) {
      syntax.add(char === '$' ? 'substitution' : 'process-substitution');
      depth += 1;
      current += char + next;
      i += 1;
      continue;
    }
    if (depth > 0) {
      if (char === '(') depth += 1;
      if (char === ')') depth -= 1;
      current += char;
      continue;
    }

    if (char === '>' && command.slice(i - 1, i + 3) === '2>&1') {
      current += '>&1';
      i += 2;
      continue;
    }
    if (char === '<' && next === '<') {
      syntax.add('redirect');
      heredocs.push(readHeredocDelimiter(command, i + 2));
      current += '<<';
      i += 1;
      continue;
    }
    if (char === '>' || char === '<' || (char === '&' && next === '>')) {
      syntax.add('redirect');
      current += char;
      continue;
    }
    if (char === '&' && (command[i - 1] === '>' || command[i - 1] === '<')) {
      current += char;
      continue;
    }

    if (char === '\n' && heredocs.length > 0) {
      i = skipHeredocBodies(command, i, heredocs);
      heredocs = [];
      flush();
      continue;
    }
    if (char === ';' || char === '\n' || char === '|' || char === '&') {
      if (next === char || (char === '|' && next === '&')) i += 1;
      flush();
      continue;
    }
    current += char;
  }
  flush();
  return segments;
}

function matchesPattern(command: string, pattern: string): boolean {
  if (!pattern.endsWith(' *')) return command === pattern;
  const prefix = pattern.slice(0, -2);
  return command === prefix || command.startsWith(`${prefix} `);
}

function isDiffWithoutFiles({ command, syntax }: Segment): boolean {
  const [name, ...args] = command.split(/\s+/u);
  return (
    name === 'diff' &&
    (syntax.includes('process-substitution') || args.includes('-'))
  );
}

export function findPitfall(
  command: string,
  excludedCommands: string[],
): Pitfall | null {
  const segments = scanCommands(command);

  const diff = segments.find(isDiffWithoutFiles);
  if (diff) return { kind: 'diff-without-files', diff: diff.text };

  const matched = segments.filter((segment) =>
    excludedCommands.some((pattern) =>
      matchesPattern(segment.command, pattern),
    ),
  );
  const [first] = matched;
  if (!first) return null;
  const others = segments
    .filter((segment) => !matched.includes(segment))
    .map((segment) => segment.text);
  const syntax = [...new Set(matched.flatMap((segment) => segment.syntax))];
  if (others.length === 0 && syntax.length === 0) return null;
  return { kind: 'stays-inside', excluded: first.text, others, syntax };
}

const SYNTAX_LABEL = {
  substitution: 'コマンド置換（$(…) や `…`）',
  'process-substitution': 'プロセス置換（<(…)）',
  redirect: '2>&1 以外のリダイレクトやヒアドキュメント',
  subshell: 'サブシェルやグループ（( … ) や { … }）',
} satisfies Record<Syntax, string>;

export function denyReason(pitfall: Pitfall): string {
  switch (pitfall.kind) {
    case 'diff-without-files':
      return [
        `\`${pitfall.diff}\` は、サンドボックスの中ではプロセス置換も標準入力（-）も読めずに「Operation not permitted」で失敗します。`,
        '`git diff --no-index <(…) <(…)` を使うか、それぞれを $TMPDIR のファイルに書いてから diff してください。',
      ].join('\n');
    case 'stays-inside': {
      const reasons = [
        ...(pitfall.others.length > 0
          ? [
              `ほかのコマンド（${pitfall.others.map((other) => `\`${other}\``).join('、')}）と同じ呼び出しにある`,
            ]
          : []),
        ...pitfall.syntax.map((syntax) => `${SYNTAX_LABEL[syntax]}を含む`),
      ];
      return [
        `\`${pitfall.excluded}\` は sandbox.excludedCommands に入っていますが、この呼び出しは丸ごとサンドボックスの中で動きます（${reasons.join('、')}）。`,
        '外で動かす理由（TLS の検証、アプリとの通信）が中では満たせないので失敗します。外で動かすコマンドは、それだけで1つの呼び出しにしてください（2>&1 は付けられます）。',
        '- cd は前の呼び出しで実行する（作業ディレクトリは次の呼び出しに引き継がれます）',
        '- gh の出力の加工は --jq か --template で行う',
        '- PR の本文のような長い文字列は Write ツールでファイルに書き、--body-file <パス> のように渡す',
      ].join('\n');
    }
    default: {
      const unexpected: never = pitfall;
      throw new Error(`未対応の kind: ${JSON.stringify(unexpected)}`);
    }
  }
}

function commandOf(raw: string): string {
  const value: unknown = raw.trim() ? JSON.parse(raw) : {};
  if (!isRecord(value) || !isRecord(value['tool_input'])) return '';
  const { command } = value['tool_input'];
  return typeof command === 'string' ? command : '';
}

async function main(): Promise<void> {
  if (process.env['ENABLE_SANDBOX_PITFALLS_GUARD'] === '0') return;
  const command = commandOf(await text(process.stdin));
  if (!command) return;
  const pitfall = findPitfall(command, await loadExcludedCommands());
  if (!pitfall) return;
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: denyReason(pitfall),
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
