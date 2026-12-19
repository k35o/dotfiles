import { describe, expect, test } from 'bun:test';

import {
  findBlocked,
  loadExcludedCommands,
  splitCommands,
} from '../cd-excluded.ts';

const excluded = await loadExcludedCommands();

describe('loadExcludedCommands', () => {
  test('reads the excluded commands from settings.json', () => {
    expect(excluded).toContain('git commit *');
    expect(excluded).toContain('gh *');
    expect(excluded).toContain('tailscale serve *');
  });
});

describe('splitCommands', () => {
  test('splits on && || ; | and newlines', () => {
    expect(splitCommands('a && b || c; d | e\nf')).toEqual([
      'a',
      'b',
      'c',
      'd',
      'e',
      'f',
    ]);
  });

  test('keeps separators inside quotes', () => {
    expect(splitCommands(`git commit -m "a && b" && echo 'c; d'`)).toEqual([
      'git commit -m "a && b"',
      "echo 'c; d'",
    ]);
  });
});

describe('findBlocked', () => {
  test('cd before gh is blocked', () => {
    expect(findBlocked('cd /repo && gh pr view 1', excluded)).toEqual({
      cd: 'cd /repo',
      excluded: 'gh pr view 1',
    });
  });

  test('cd before git commit is blocked', () => {
    expect(
      findBlocked('cd /repo && git add a && git commit -m x', excluded),
    ).toEqual({ cd: 'cd /repo', excluded: 'git commit -m x' });
  });

  test('pushd and a semicolon are blocked too', () => {
    expect(
      findBlocked('pushd /repo; tailscale serve --bg 5287', excluded),
    ).toEqual({ cd: 'pushd /repo', excluded: 'tailscale serve --bg 5287' });
  });

  test('excluded command alone passes', () => {
    expect(findBlocked('gh pr view 1', excluded)).toBeNull();
  });

  test('cd with sandboxed commands only passes', () => {
    expect(findBlocked('cd /repo && pnpm test', excluded)).toBeNull();
  });

  test('cd written inside quotes passes', () => {
    expect(
      findBlocked('git commit -m "cd foo && gh bar"', excluded),
    ).toBeNull();
  });

  test('command that only shares the prefix passes', () => {
    expect(findBlocked('cd /repo && ghq list', excluded)).toBeNull();
  });
});
