import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  isEnglishProse,
  postToolBatchDecision,
  preToolUseDecision,
  stopDecision,
} from '../../dot_claude/security-hooks/keep-japanese.ts';

const ENGLISH =
  'The tests are running in the background. I will report the results once they finish.';
const JAPANESE =
  'テストをバックグラウンドで流しています。終わったら結果を報告します。';

describe('isEnglishProse', () => {
  describe('English', () => {
    test('plain English report', () => {
      expect(isEnglishProse(ENGLISH)).toBe(true);
    });

    test('English sentence that quotes a Japanese phrase', () => {
      expect(
        isEnglishProse(
          'Both edits only swap 「列グループの」 for 「列を区切る」 in the existing explanations.',
        ),
      ).toBe(true);
    });

    test('English sentence that names a Japanese UI label', () => {
      expect(isEnglishProse('Click the 探索 icon in the left nav.')).toBe(true);
    });

    test('terse English without function words', () => {
      expect(
        isEnglishProse('Mechanical replacements via sed across the six files.'),
      ).toBe(true);
    });

    test('English paragraph that outweighs a Japanese line', () => {
      expect(isEnglishProse(`完了です。\n${ENGLISH}`)).toBe(true);
    });
  });

  describe('Japanese', () => {
    test('plain Japanese report', () => {
      expect(isEnglishProse(JAPANESE)).toBe(false);
    });

    test('Japanese sentence full of English identifiers', () => {
      expect(
        isEnglishProse(
          '残りは code-preview・miniature・standalone-preview と story 3 本です。',
        ),
      ).toBe(false);
    });

    test('terse Japanese with English terms and few particles', () => {
      expect(
        isEnglishProse(
          'CI 失敗は全て semver 6.3.2 の minimumReleaseAge 違反（install 段階）。',
        ),
      ).toBe(false);
    });

    test('Japanese sentence with English loanwords used grammatically', () => {
      expect(
        isEnglishProse(
          'for ループと if 文を使って、each の中で map を呼びます。',
        ),
      ).toBe(false);
    });

    test('Japanese sentence with a long file path', () => {
      expect(
        isEnglishProse(
          '下書きは /private/tmp/claude-1895546964/82a17c32-46ca-4161-be6f/scratchpad/issue-121.md にあります。',
        ),
      ).toBe(false);
    });
  });

  describe('not prose', () => {
    test('short reply', () => {
      expect(isEnglishProse('OK, done.')).toBe(false);
    });

    test('English inside a code block', () => {
      expect(
        isEnglishProse(
          '次のコマンドを実行します。\n```bash\nnpm install && npm run build && npm test -- --coverage\n```',
        ),
      ).toBe(false);
    });

    test('inline code, URLs and Markdown links', () => {
      expect(
        isEnglishProse(
          '`git push --force-with-lease origin main` の前に [Getting Started with the CLI](https://example.com/docs/getting-started) と https://example.com/docs/install-the-tools を読んでください。',
        ),
      ).toBe(false);
    });

    test('JSON output', () => {
      expect(
        isEnglishProse(
          JSON.stringify({ status: 'ok', summary: ENGLISH, items: [ENGLISH] }),
        ),
      ).toBe(false);
    });
  });
});

type Entry = Record<string, unknown>;

const prompt = (text: string): Entry => ({
  type: 'user',
  message: { role: 'user', content: text },
});
const toolResult = (): Entry => ({
  type: 'user',
  message: {
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }],
  },
});
const text = (value: string): Entry => ({
  type: 'assistant',
  message: { role: 'assistant', content: [{ type: 'text', text: value }] },
});
const update = (value: string, display = 'updates'): Entry => ({
  type: 'assistant',
  thinkingDisplay: display,
  message: {
    role: 'assistant',
    content: [{ type: 'thinking', thinking: value }],
  },
});
const toolUse = (): Entry => ({
  type: 'assistant',
  message: {
    role: 'assistant',
    content: [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }],
  },
});

describe('postToolBatchDecision', () => {
  let dir: string;
  let count = 0;

  const transcript = (...entries: Entry[]): string => {
    const path = join(dir, `${count++}.jsonl`);
    writeFileSync(
      path,
      entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''),
    );
    return path;
  };

  const nudged = async (
    entries: Entry[],
    toolInput: Record<string, unknown> = {},
  ): Promise<boolean> => {
    const decision = await postToolBatchDecision({
      transcript_path: transcript(...entries),
      tool_calls: [{ tool_name: 'Bash', tool_input: toolInput }],
    });
    return decision !== null;
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'keep-japanese-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test('English text before the tool call is corrected', async () => {
    expect(await nudged([prompt('直して'), text(ENGLISH), toolUse()])).toBe(
      true,
    );
  });

  test('Japanese text before the tool call passes', async () => {
    expect(await nudged([prompt('直して'), text(JAPANESE), toolUse()])).toBe(
      false,
    );
  });

  test('English progress update shown as thinking is corrected', async () => {
    expect(await nudged([prompt('直して'), update(ENGLISH), toolUse()])).toBe(
      true,
    );
  });

  test('thinking that is not shown to the user is ignored', async () => {
    expect(
      await nudged([
        prompt('直して'),
        update(ENGLISH, 'summarized'),
        toolUse(),
      ]),
    ).toBe(false);
  });

  test('English from an earlier batch is not corrected again', async () => {
    expect(
      await nudged([
        prompt('直して'),
        text(ENGLISH),
        toolUse(),
        toolResult(),
        text(JAPANESE),
        toolUse(),
      ]),
    ).toBe(false);
  });

  test('results of the batch already in the transcript are skipped', async () => {
    expect(
      await nudged([prompt('直して'), text(ENGLISH), toolUse(), toolResult()]),
    ).toBe(true);
  });

  test('launching background work is followed by a reminder', async () => {
    expect(
      await nudged([prompt('直して'), text(JAPANESE), toolUse()], {
        command: 'pnpm test',
        run_in_background: true,
      }),
    ).toBe(true);
  });

  test('the reminder is written in Japanese', async () => {
    const decision = await postToolBatchDecision({
      transcript_path: transcript(prompt('直して'), text(ENGLISH), toolUse()),
      tool_calls: [{ tool_name: 'Bash', tool_input: {} }],
    });
    expect(
      isEnglishProse(decision?.hookSpecificOutput.additionalContext ?? ''),
    ).toBe(false);
  });

  test('missing transcript passes', async () => {
    expect(
      await postToolBatchDecision({
        transcript_path: join(dir, 'missing.jsonl'),
        tool_calls: [],
      }),
    ).toBeNull();
  });
});

describe('preToolUseDecision', () => {
  const denied = (toolName: string, toolInput: unknown): boolean =>
    preToolUseDecision({ tool_name: toolName, tool_input: toolInput })
      ?.hookSpecificOutput.permissionDecision === 'deny';

  test('English recap in the next-step box is denied', () => {
    expect(denied('mcp__ccd_turn__wrap_up', { recap: ENGLISH })).toBe(true);
  });

  test('English question under a Japanese recap is denied', () => {
    expect(
      denied('mcp__ccd_turn__wrap_up', {
        recap: JAPANESE,
        ask: 'Should I publish the page to production now?',
      }),
    ).toBe(true);
  });

  test('Japanese box passes', () => {
    expect(
      denied('mcp__ccd_turn__wrap_up', {
        recap: JAPANESE,
        ask: 'この内容でコミットしますか？',
        actions: [{ label: 'Commit' }],
      }),
    ).toBe(false);
  });

  test('other tools are not inspected', () => {
    expect(denied('Bash', { command: ENGLISH })).toBe(false);
  });
});

describe('stopDecision', () => {
  test('English final answer is sent back', () => {
    expect(stopDecision({ last_assistant_message: ENGLISH })?.decision).toBe(
      'block',
    );
  });

  test('Japanese final answer passes', () => {
    expect(stopDecision({ last_assistant_message: JAPANESE })).toBeNull();
  });

  test('rewrite after a send-back passes even if it is English', () => {
    expect(
      stopDecision({ last_assistant_message: ENGLISH, stop_hook_active: true }),
    ).toBeNull();
  });

  test('turn without a final answer passes', () => {
    expect(stopDecision({})).toBeNull();
  });
});
