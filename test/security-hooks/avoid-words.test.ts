import { describe, expect, test } from 'bun:test';

import {
  findWords,
  loadWords,
  stopDecision,
} from '../../dot_claude/security-hooks/avoid-words.ts';

const words = await loadWords();

describe('findWords', () => {
  test('stiff word in prose', () => {
    expect(findWords('値は設定から導出します。', words)).toEqual([
      { word: '導出', replacement: '求める、計算する' },
    ]);
  });

  test('metaphor for the main point', () => {
    expect(findWords('この変更の肝はキャッシュです。', words)).toEqual([
      { word: '肝', replacement: '何が中心かをそのまま書く' },
    ]);
  });

  test('abstract word written in hiragana', () => {
    expect(findWords('さまざまな環境で試しました。', words)).toEqual([
      { word: 'さまざまな', replacement: '何があるかを挙げる' },
    ]);
  });

  test('same word twice is reported once', () => {
    expect(findWords('導出して、さらに導出します。', words)).toHaveLength(1);
  });

  test('words that only share the kanji pass', () => {
    expect(
      findWords(
        '肝心の設定が抜けていたので、電柱の本数を柱状グラフにしました。',
        words,
      ),
    ).toEqual([]);
  });

  test('words in code pass', () => {
    expect(
      findWords('`正本.md`を開きます。\n```\nconst 導出 = 1;\n```', words),
    ).toEqual([]);
  });

  test('quoted words pass', () => {
    expect(findWords('「導出」は「求める」に言い換えます。', words)).toEqual(
      [],
    );
  });
});

describe('stopDecision', () => {
  test('final answer with a listed word is sent back with its replacement', () => {
    const output = stopDecision(
      { last_assistant_message: '値は設定から導出します。' },
      words,
    );
    expect(output?.decision).toBe('block');
    expect(output?.reason).toContain('「導出」→ 求める、計算する');
  });

  test('final answer without listed words passes', () => {
    expect(
      stopDecision({ last_assistant_message: '値は設定から求めます。' }, words),
    ).toBeNull();
  });

  test('rewrite after a send-back passes even if a word remains', () => {
    expect(
      stopDecision(
        {
          last_assistant_message: '値は設定から導出します。',
          stop_hook_active: true,
        },
        words,
      ),
    ).toBeNull();
  });

  test('turn without a final answer passes', () => {
    expect(stopDecision({}, words)).toBeNull();
  });
});
