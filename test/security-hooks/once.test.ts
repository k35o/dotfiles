import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';

import { oncePerTurn } from '../../dot_claude/security-hooks/once.ts';

const FIRST = { session_id: 's', stop_hook_active: false };
const CONTINUED = { session_id: 's', stop_hook_active: true };
const block = (): string => 'block';

let dir = '';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'once-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('oncePerTurn', () => {
  test('a turn another hook sent back is blocked and remembered', () => {
    expect(oncePerTurn('a', CONTINUED, block, dir)).toBe('block');
    expect(readdirSync(dir)).toHaveLength(1);
  });

  test('a turn the same hook already sent back passes without a check', () => {
    oncePerTurn('a', FIRST, block, dir);
    let checked = false;
    const output = oncePerTurn(
      'a',
      CONTINUED,
      () => {
        checked = true;
        return 'block';
      },
      dir,
    );
    expect(output).toBeNull();
    expect(checked).toBe(false);
  });

  test('a new turn is checked again', () => {
    oncePerTurn('a', FIRST, block, dir);
    expect(oncePerTurn('a', FIRST, () => null, dir)).toBeNull();
    expect(readdirSync(dir)).toEqual([]);
    expect(oncePerTurn('a', CONTINUED, block, dir)).toBe('block');
  });

  test('hooks and sessions do not affect each other', () => {
    oncePerTurn('a', FIRST, block, dir);
    expect(oncePerTurn('b', CONTINUED, block, dir)).toBe('block');
    expect(
      oncePerTurn('a', { ...CONTINUED, session_id: 't' }, block, dir),
    ).toBe('block');
  });

  test('markers older than a day are deleted', () => {
    const old = join(dir, 'a-old');
    writeFileSync(old, '');
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    utimesSync(old, twoDaysAgo, twoDaysAgo);
    oncePerTurn('a', FIRST, block, dir);
    expect(existsSync(old)).toBe(false);
  });
});

describe('Stop hooks after another hook sent the turn back', () => {
  test.each([
    [
      'keep-japanese.ts',
      'The tests are running now. I will report the results once they finish.',
    ],
    ['avoid-words.ts', '値は設定から導出します。'],
  ])('%s blocks once', (file, message) => {
    const hook = fileURLToPath(
      new URL(`../../dot_claude/security-hooks/${file}`, import.meta.url),
    );
    const run = (): string =>
      spawnSync(process.execPath, [hook], {
        encoding: 'utf8',
        env: { ...process.env, HOME: dir },
        input: JSON.stringify({
          ...CONTINUED,
          hook_event_name: 'Stop',
          last_assistant_message: message,
        }),
      }).stdout;
    expect(run()).toContain('"decision":"block"');
    expect(run()).toBe('');
  });
});
