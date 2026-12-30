#!/usr/bin/env bun
/**
 * Stop に登録する。
 * Disable: ENABLE_AVOID_WORDS=0
 */

import { readFile } from 'node:fs/promises';
import process from 'node:process';
import { text } from 'node:stream/consumers';
import { URL } from 'node:url';

import { oncePerTurn } from './once.ts';
import { isRecord } from './payload.ts';
import { proseOf } from './prose.ts';

export type Word = { pattern: RegExp; replacement: string };

export type Found = { word: string; replacement: string };

export type StopPayload = {
  session_id?: string;
  last_assistant_message?: string;
  stop_hook_active?: boolean;
};

// ホームからではなくこのファイルから辿るのは、リポジトリのままテストしても
// chezmoi の展開先で動かしても、同じ一覧を読めるようにするため
const WORD_LIST = new URL(
  '../skills/writing-review/references/words.tsv',
  import.meta.url,
);

function parseWords(tsv: string): Word[] {
  return tsv
    .split('\n')
    .slice(1)
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const [pattern = '', replacement = ''] = line.split('\t');
      return { pattern: new RegExp(pattern, 'u'), replacement };
    });
}

export async function loadWords(): Promise<Word[]> {
  return parseWords(await readFile(WORD_LIST, 'utf8'));
}

/**
 * 地の文に出てくる一覧の語を、パターンごとに最初の1つだけ返す。コード、パス、引用は見ない。
 */
export function findWords(message: string, words: Word[]): Found[] {
  const prose = proseOf(message);
  return words.flatMap(({ pattern, replacement }) => {
    const match = pattern.exec(prose);
    return match ? [{ word: match[0], replacement }] : [];
  });
}

/**
 * 最後の回答に一覧の語があれば、ターンを終えずに書き直させる出力を返す。通すときは null。
 */
export function stopDecision(
  payload: StopPayload,
  words: Word[],
): { decision: 'block'; reason: string } | null {
  const found = findWords(payload.last_assistant_message ?? '', words);
  if (found.length === 0) return null;
  const list = found
    .map(({ word, replacement }) => `- 「${word}」→ ${replacement}`)
    .join('\n');
  return {
    decision: 'block',
    reason: `最後の回答に言い換える語があります。\n${list}\n言い換えて、同じ内容を書き直してください。前置きや謝罪は要りません。`,
  };
}

function parsePayload(raw: string): StopPayload {
  const value: unknown = raw.trim() ? JSON.parse(raw) : {};
  if (!isRecord(value)) return {};
  const session = value['session_id'];
  const message = value['last_assistant_message'];
  return {
    session_id: typeof session === 'string' ? session : undefined,
    last_assistant_message: typeof message === 'string' ? message : undefined,
    stop_hook_active: value['stop_hook_active'] === true,
  };
}

async function main(): Promise<void> {
  if (process.env['ENABLE_AVOID_WORDS'] === '0') return;
  const payload = parsePayload(await text(process.stdin));
  const words = await loadWords();
  const output = oncePerTurn('avoid-words', payload, () =>
    stopDecision(payload, words),
  );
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
