#!/usr/bin/env bun
/**
 * サンドボックスの中で失敗する Bash の書き方を、実行する前に止める PreToolUse フック（matcher = "Bash"）。
 *
 * Disable: ENABLE_SANDBOX_PITFALLS_GUARD=0
 * 常に exit 0（fail open）。
 */

import { readFile } from 'node:fs/promises';
import process from 'node:process';
import { URL } from 'node:url';

import { isRecord, readCommand } from './payload.ts';

export type Syntax =
  | 'substitution'
  | 'process-substitution'
  | 'redirect'
  | 'subshell'
  | 'control-flow';

export type Segment = {
  text: string;
  command: string;
  nested: Segment[];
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

const CONTROL_KEYWORDS = /^(?:(?:if|elif|while|until|then|else|do|!)\s+)+/u;

function toSegment(
  raw: string,
  syntax: Set<Syntax>,
  nested: Segment[],
): Segment | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const ungrouped = trimmed.replace(/^[({]\s*/u, '').replace(/\s*[)}]$/u, '');
  if (ungrouped !== trimmed) syntax.add('subshell');
  const command = ungrouped.replace(CONTROL_KEYWORDS, '');
  if (command !== ungrouped) syntax.add('control-flow');
  return { text: trimmed, command, nested, syntax: [...syntax] };
}

// 置換の中身は、括弧の対応だけを数えると、引用符やヒアドキュメントの中の ) で終わりを取り違える。
// 外側と同じ走査を開き括弧の次から始めて、対応する ) で止める
function scan(
  command: string,
  start: number,
  insideSubstitution: boolean,
): { segments: Segment[]; end: number } {
  const segments: Segment[] = [];
  let current = '';
  let nested: Segment[] = [];
  let syntax = new Set<Syntax>();
  let quote: '"' | "'" | null = null;
  let depth = 0;
  let heredocs: string[] = [];

  const flush = (): void => {
    const segment = toSegment(current, syntax, nested);
    if (segment) segments.push(segment);
    current = '';
    nested = [];
    syntax = new Set();
  };

  const takeSubstitution = (open: number): number => {
    const inner = scan(command, open + 2, true);
    nested.push(...inner.segments);
    current += command.slice(open, inner.end + 1);
    return inner.end;
  };

  // バッククォートは入れ子を \` と書くので、閉じる ` までを切り出し、1段ぶんのエスケープを外してから走査する
  const takeBackticks = (open: number): number => {
    const body =
      /^(?:\\[\s\S]|[^\\`])*/u.exec(command.slice(open + 1))?.[0] ?? '';
    const end = open + 1 + body.length;
    nested.push(...scanCommands(body.replaceAll(/\\([\\`$])/gu, '$1')));
    current += command.slice(open, end + 1);
    return end;
  };

  for (let i = start; i < command.length; i += 1) {
    const char = command[i] ?? '';
    const next = command[i + 1] ?? '';

    if (quote === "'") {
      current += char;
      if (char === "'") quote = null;
      continue;
    }
    if (quote === '"' && char === '$' && next === '(') {
      syntax.add('substitution');
      i = takeSubstitution(i);
      continue;
    }
    if (char === '`') {
      syntax.add('substitution');
      i = takeBackticks(i);
      continue;
    }
    if (quote === '"') {
      current += char;
      if (char === '\\') {
        current += next;
        i += 1;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }

    if (char === '\\') {
      current += char + next;
      i += 1;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      current += char;
      continue;
    }
    if (next === '(' && (char === '$' || char === '<' || char === '>')) {
      syntax.add(char === '$' ? 'substitution' : 'process-substitution');
      i = takeSubstitution(i);
      continue;
    }
    if (insideSubstitution && char === '(') depth += 1;
    if (insideSubstitution && char === ')') {
      if (depth === 0) {
        flush();
        return { segments, end: i };
      }
      depth -= 1;
    }
    // 逃がした空白のあとの # は、語の途中にある
    if (char === '#' && /(?:^|[^\\]\s|\\\n)$/u.test(current)) {
      const newline = command.indexOf('\n', i);
      i = (newline === -1 ? command.length : newline) - 1;
      continue;
    }

    if (char === '>' && command.slice(i - 1, i + 3) === '2>&1') {
      current += '>&1';
      i += 2;
      continue;
    }
    if (command.startsWith('<<<', i)) {
      syntax.add('redirect');
      current += '<<<';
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
  return { segments, end: command.length };
}

export function scanCommands(command: string): Segment[] {
  return scan(command, 0, false).segments;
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

const SUBSTITUTIONS: Syntax[] = ['substitution', 'process-substitution'];

function shown({ text, command, syntax }: Segment): string {
  return syntax.includes('control-flow') ? command : text;
}

function nestedIn({ nested }: Segment): Segment[] {
  return nested.flatMap((segment) => [segment, ...nestedIn(segment)]);
}

export function findPitfall(
  command: string,
  excludedCommands: string[],
): Pitfall | null {
  const segments = scanCommands(command);

  const diff = segments.find(isDiffWithoutFiles);
  if (diff) return { kind: 'diff-without-files', diff: diff.text };

  const isExcluded = (segment: Segment): boolean =>
    excludedCommands.some((pattern) =>
      matchesPattern(segment.command, pattern),
    );
  const othersThan = (picked: Segment[]): string[] =>
    segments
      .filter((segment) => !picked.includes(segment))
      .map((segment) => segment.text);

  const matched = segments.filter(isExcluded);
  const [first] = matched;
  if (first) {
    const others = othersThan(matched);
    const syntax = [...new Set(matched.flatMap((segment) => segment.syntax))];
    if (others.length === 0 && syntax.length === 0) return null;
    return { kind: 'stays-inside', excluded: shown(first), others, syntax };
  }

  const holders = segments.filter((segment) =>
    nestedIn(segment).some(isExcluded),
  );
  const inside = holders.flatMap(nestedIn).find(isExcluded);
  if (!inside) return null;
  return {
    kind: 'stays-inside',
    excluded: shown(inside),
    others: othersThan(holders),
    syntax: SUBSTITUTIONS.filter((syntax) =>
      holders.some((segment) => segment.syntax.includes(syntax)),
    ),
  };
}

const SYNTAX_LABEL = {
  substitution: 'コマンド置換（$(…) や `…`）',
  'process-substitution': 'プロセス置換（<(…)）',
  redirect: '2>&1 以外のリダイレクトやヒアドキュメント',
  subshell: 'サブシェルやグループ（( … ) や { … }）',
  'control-flow': 'if・for・while などの制御構文',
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

async function main(): Promise<void> {
  if (process.env['ENABLE_SANDBOX_PITFALLS_GUARD'] === '0') return;
  const command = await readCommand();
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
