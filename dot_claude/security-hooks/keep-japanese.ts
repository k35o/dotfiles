#!/usr/bin/env bun
/**
 * PostToolBatch、PreToolUse（matcher = "mcp__.*__wrap_up"）、Stop に登録する。
 * Disable: ENABLE_KEEP_JAPANESE=0
 */

import { Buffer } from 'node:buffer';
import { readFile } from 'node:fs/promises';
import process from 'node:process';

type Block = { type?: unknown; text?: unknown; thinking?: unknown };

type Entry = {
  type?: unknown;
  thinkingDisplay?: unknown;
  message?: { content?: unknown };
};

export type PostToolBatchPayload = {
  transcript_path?: string;
  tool_calls?: { tool_name?: string; tool_input?: unknown }[];
};

export type PreToolUsePayload = {
  tool_name?: string;
  tool_input?: unknown;
};

export type StopPayload = {
  last_assistant_message?: string;
  stop_hook_active?: boolean;
};

const MIN_ENGLISH_CHARS = 20;

const FUNCTION_WORDS = new Set(
  `a an the is are was were be been am do does did have has had
will would can could should may might must
i i'm i'll i've i'd you you're your we we'll we're it it's its they
this that these those there there's here
to of in on at by for from with into about after before over under until
and or but so if then than because while when once
not no now next just also only which what who how why let let's`.split(/\s+/u),
);

const NOT_PROSE = [
  /```[\s\S]*?```/gu,
  /`[^`\n]*`/gu,
  /\[[^\]]*\]\([^)]*\)/gu,
  /[\w.:~@%+=&?#-]*[/\\][\w.:~@%+=&?#/\\-]*/gu,
  /[\w.+-]+@[\w-]+\.[\w.-]+/gu,
  // 引用した語句は書き手の地の文ではないので、どちらの言語にも数えない
  /「[^」\n]*」|『[^』\n]*』|"[^"\n]*"|“[^”\n]*”/gu,
];

const WORD = /(?<!\w)[A-Za-z]+(?:['’][A-Za-z]+)?(?!\w)/gu;
const HIRAGANA_RUN = /\p{Script=Hiragana}+/gu;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HAN = /\p{Script=Han}/u;
const SENTENCES = new Intl.Segmenter('ja', { granularity: 'sentence' });

const DRIFTED =
  '直前の本文が英語になっています。ユーザーへの報告と回答は日本語で書いてください。コード、コマンド、識別子、引用は元の言語のままで構いません。';
const WAITING =
  'バックグラウンドで処理を始めました。待っている間の報告や結果の報告も、日本語で書いてください。';
const REWRITE =
  '最後の回答が英語で書かれています。ユーザーは日本語でのやり取りを求めているので、同じ内容を日本語で書き直してください。前置きや謝罪は要りません。';
const REWRITE_BOX =
  '「次の一手」の箱の recap か ask が英語です。日本語に書き直して、もう一度呼んでください。';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// 日本語の文に混ざる英語は名詞（識別子や用語）で、文法を担うのは助詞（ひらがな）。
// 英字とかなの量を比べると、英単語の多い日本語の文と日本語の固有名詞を含む英語の文を
// 取り違えるので、文法語どうし（英語の機能語とひらがなの連なり）を比べる
function languageOf(sentence: string): 'en' | 'ja' | null {
  const words = sentence.match(WORD) ?? [];
  const functionWords = words.filter((word) =>
    FUNCTION_WORDS.has(word.toLowerCase().replace('’', "'")),
  ).length;
  const particles = sentence.match(HIRAGANA_RUN)?.length ?? 0;
  if (functionWords >= 2 && functionWords > particles) return 'en';
  const hasKana = KANA.test(sentence);
  if (!hasKana && !HAN.test(sentence) && words.length >= 3) return 'en';
  return hasKana ? 'ja' : null;
}

/**
 * 地の文の多くが英語なら true。コード、URL、パス、引用は数えない。
 */
export function isEnglishProse(text: string): boolean {
  const prose = NOT_PROSE.reduce(
    (rest, pattern) => rest.replace(pattern, ' '),
    text,
  );
  let english = 0;
  let japanese = 0;
  for (const { segment } of SENTENCES.segment(prose)) {
    for (const line of segment.split('\n')) {
      const language = languageOf(line);
      if (language === 'en') english += line.trim().length;
      if (language === 'ja') japanese += line.trim().length;
    }
  }
  return english >= MIN_ENGLISH_CHARS && english > japanese;
}

function blocksOf(entry: Entry): Block[] {
  const content = entry.message?.content;
  return Array.isArray(content) ? content.filter(isRecord) : [];
}

function parseEntry(line: string): Entry | null {
  try {
    const value: unknown = JSON.parse(line);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

async function latestResponseText(transcriptPath: string): Promise<string> {
  let raw: string;
  try {
    raw = await readFile(transcriptPath, 'utf8');
  } catch {
    return '';
  }
  const lines = raw.split('\n');
  const texts: string[] = [];
  let reachedResponse = false;
  for (let i = lines.length - 1; i >= 0; i--) {
    const entry = parseEntry(lines[i] ?? '');
    if (entry?.type === 'user') {
      if (reachedResponse) break;
      continue;
    }
    if (entry?.type !== 'assistant') continue;
    reachedResponse = true;
    for (const block of blocksOf(entry)) {
      if (block.type === 'text' && typeof block.text === 'string') {
        texts.push(block.text);
      }
      if (
        block.type === 'thinking' &&
        entry.thinkingDisplay === 'updates' &&
        typeof block.thinking === 'string'
      ) {
        texts.push(block.thinking);
      }
    }
  }
  return texts.join('\n');
}

/**
 * ツールの一括実行のあと、次のモデル呼び出しの前に差し込む文脈を返す。差し込まないときは null。
 */
export async function postToolBatchDecision(
  payload: PostToolBatchPayload,
): Promise<{
  hookSpecificOutput: {
    hookEventName: 'PostToolBatch';
    additionalContext: string;
  };
} | null> {
  const notes: string[] = [];
  if (
    payload.transcript_path &&
    isEnglishProse(await latestResponseText(payload.transcript_path))
  ) {
    notes.push(DRIFTED);
  }
  if (
    payload.tool_calls?.some(
      (call) =>
        isRecord(call.tool_input) &&
        call.tool_input['run_in_background'] === true,
    )
  ) {
    notes.push(WAITING);
  }
  if (notes.length === 0) return null;
  return {
    hookSpecificOutput: {
      hookEventName: 'PostToolBatch',
      additionalContext: notes.join('\n'),
    },
  };
}

/**
 * 「次の一手」の箱が英語なら、画面に出る前に deny する出力を返す。通すときは null。
 */
export function preToolUseDecision(payload: PreToolUsePayload): {
  hookSpecificOutput: {
    hookEventName: 'PreToolUse';
    permissionDecision: 'deny';
    permissionDecisionReason: string;
  };
} | null {
  if (!payload.tool_name?.endsWith('__wrap_up')) return null;
  const input = isRecord(payload.tool_input) ? payload.tool_input : {};
  const english = [input['recap'], input['ask']].some(
    (field) => typeof field === 'string' && isEnglishProse(field),
  );
  if (!english) return null;
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: REWRITE_BOX,
    },
  };
}

/**
 * 最後の回答が英語なら、ターンを終えずに書き直させる出力を返す。通すときは null。
 */
export function stopDecision(
  payload: StopPayload,
): { decision: 'block'; reason: string } | null {
  if (payload.stop_hook_active) return null;
  if (!isEnglishProse(payload.last_assistant_message ?? '')) return null;
  return { decision: 'block', reason: REWRITE };
}

async function readPayload(): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  const payload: unknown = raw.trim() ? JSON.parse(raw) : {};
  return isRecord(payload) ? payload : {};
}

function decide(
  payload: Record<string, unknown>,
): Promise<object | null> | object | null {
  switch (payload['hook_event_name']) {
    case 'PostToolBatch':
      return postToolBatchDecision(payload as PostToolBatchPayload);
    case 'PreToolUse':
      return preToolUseDecision(payload as PreToolUsePayload);
    case 'Stop':
      return stopDecision(payload as StopPayload);
    default:
      return null;
  }
}

async function main(): Promise<void> {
  if (process.env['ENABLE_KEEP_JAPANESE'] === '0') return;
  const output = await decide(await readPayload());
  if (output) process.stdout.write(JSON.stringify(output));
}

if (import.meta.main) {
  try {
    await main();
  } catch {
    // fail open
  }
  process.exit(0);
}
