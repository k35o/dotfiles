import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  declaresCheck,
  fingerprint,
  managerOf,
  sandboxSettings,
  settle,
  workTreeOf,
  type Memory,
  type Outcome,
} from '../../dot_claude/security-hooks/check-fast.ts';

const passes = (): Outcome => 'passed';
const fails = (): Outcome => 'failed';
const noSandbox = (): Outcome => 'no-sandbox';

describe('declaresCheck', () => {
  test('package.json with check:fast', () => {
    expect(declaresCheck({ scripts: { 'check:fast': 'vp check' } })).toBe(true);
  });

  test('package.json with only other scripts', () => {
    expect(declaresCheck({ scripts: { check: 'vp check' } })).toBe(false);
  });

  test('package.json without scripts', () => {
    expect(declaresCheck({ name: 'x' })).toBe(false);
  });

  test('missing package.json', () => {
    expect(declaresCheck(null)).toBe(false);
  });
});

describe('managerOf', () => {
  test('repository with package-lock.json runs npm', () => {
    const dir = mkdtempSync(join(tmpdir(), 'check-fast-'));
    writeFileSync(join(dir, 'package-lock.json'), '{}');
    expect(managerOf(dir)).toBe('npm');
  });

  test('any other repository runs pnpm', () => {
    expect(managerOf(mkdtempSync(join(tmpdir(), 'check-fast-')))).toBe('pnpm');
  });
});

describe('settle', () => {
  test('state already passed is not checked again', () => {
    const memory: Memory = { passed: 'a', failures: 0 };
    expect(
      settle({ fingerprint: 'a', memory, manager: 'pnpm', run: fails }),
    ).toEqual({ memory, output: null });
  });

  test('changed state that passes is remembered and lets Claude stop', () => {
    expect(
      settle({
        fingerprint: 'b',
        memory: { passed: 'a', failures: 2 },
        manager: 'pnpm',
        run: passes,
      }),
    ).toEqual({ memory: { passed: 'b', failures: 0 }, output: null });
  });

  test('failure in an npm repository points at npm', () => {
    const { output } = settle({
      fingerprint: 'b',
      memory: { passed: 'a', failures: 0 },
      manager: 'npm',
      run: fails,
    });
    expect(output).toEqual({
      decision: 'block',
      reason:
        'check:fast が落ちました。npm run check:fast を実行して出力を確かめ、直してください。このフックは check:fast を、通信なし・書き込みは作業ツリーと一時ディレクトリだけのサンドボックスで動かしています。',
    });
  });

  test('changed state that fails is sent back to Claude', () => {
    const { memory, output } = settle({
      fingerprint: 'b',
      memory: { passed: 'a', failures: 0 },
      manager: 'pnpm',
      run: fails,
    });
    expect(memory).toEqual({ passed: 'a', failures: 1 });
    expect(output).toEqual({
      decision: 'block',
      reason:
        'check:fast が落ちました。pnpm run check:fast を実行して出力を確かめ、直してください。このフックは check:fast を、通信なし・書き込みは作業ツリーと一時ディレクトリだけのサンドボックスで動かしています。',
    });
  });

  test('third failure in a row stops sending back and tells the user', () => {
    const { memory, output } = settle({
      fingerprint: 'c',
      memory: { passed: 'a', failures: 2 },
      manager: 'pnpm',
      run: fails,
    });
    expect(memory).toEqual({ passed: 'a', failures: 0 });
    expect(output).toEqual({
      systemMessage:
        'check:fast が3回続けて落ちたので、Claude への差し戻しをやめました。マージする前に pnpm run check:fast を確かめてください。',
    });
  });
});

describe('settle without srt', () => {
  test('the check does not run outside the sandbox and the user is told', () => {
    const memory: Memory = { passed: 'a', failures: 1 };
    expect(
      settle({ fingerprint: 'b', memory, manager: 'pnpm', run: noSandbox }),
    ).toEqual({
      memory,
      output: {
        systemMessage:
          'srt（sandbox-runtime）が見つからないので、check:fast を動かしませんでした。サンドボックスの外では動かしません。mise install で srt を入れてください。',
      },
    });
  });
});

describe('sandboxSettings', () => {
  test('reads Claude may not do stay denied, with no network and writes only to the work tree and the given temp dir', () => {
    expect(
      sandboxSettings(
        {
          permissions: {
            deny: ['Read(**/.env)', 'Read(~/.ssh/**)', 'Bash(npx *)'],
            allow: ['Read(~/notes/**)'],
          },
        },
        '/tmp/check-fast-x',
      ),
    ).toEqual({
      network: { allowedDomains: [], deniedDomains: [] },
      filesystem: {
        denyRead: ['**/.env', '~/.ssh'],
        allowWrite: ['.', '/tmp/check-fast-x'],
        denyWrite: ['.claude/settings.json', '.claude/settings.local.json'],
      },
    });
  });

  test('settings without permissions deny no reads', () => {
    expect(
      sandboxSettings(null, '/tmp/check-fast-x').filesystem.denyRead,
    ).toEqual([]);
  });
});

const git = (dir: string, ...args: string[]) =>
  spawnSync(
    'git',
    [
      '-C',
      dir,
      '-c',
      'user.name=test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { encoding: 'utf8' },
  );

const repo = () => {
  const dir = mkdtempSync(join(tmpdir(), 'check-fast-'));
  git(dir, 'init', '--quiet');
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '--quiet', '-m', 'init');
  return dir;
};

describe('workTreeOf', () => {
  test('a session in a worktree checks that worktree, not the main checkout', () => {
    const main = repo();
    const worktree = join(mkdtempSync(join(tmpdir(), 'check-fast-')), 'wt');
    git(main, 'worktree', 'add', '--quiet', worktree);
    mkdirSync(join(worktree, 'sub'));
    expect(workTreeOf(JSON.stringify({ cwd: join(worktree, 'sub') }))).toBe(
      realpathSync(worktree),
    );
  });

  test('a session outside a git repository checks nothing', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'check-fast-'));
    expect(workTreeOf(JSON.stringify({ cwd }))).toBeNull();
  });

  test('an empty cwd checks nothing rather than the directory the hook runs in', () => {
    expect(workTreeOf(JSON.stringify({ cwd: '' }))).toBeNull();
  });

  test('input without cwd checks nothing', () => {
    expect(workTreeOf('{}')).toBeNull();
    expect(workTreeOf('')).toBeNull();
  });
});

describe('fingerprint', () => {
  test('same state gives the same value', () => {
    const dir = repo();
    expect(fingerprint(dir)).toBe(fingerprint(dir));
  });

  test('editing a tracked file changes it', () => {
    const dir = repo();
    const before = fingerprint(dir);
    writeFileSync(join(dir, 'a.txt'), 'two\n');
    expect(fingerprint(dir)).not.toBe(before);
  });

  test('editing an untracked file changes it', () => {
    const dir = repo();
    writeFileSync(join(dir, 'b.txt'), 'one\n');
    const before = fingerprint(dir);
    writeFileSync(join(dir, 'b.txt'), 'two\n');
    expect(fingerprint(dir)).not.toBe(before);
  });

  test('committing the change keeps it different from before the change', () => {
    const dir = repo();
    const before = fingerprint(dir);
    writeFileSync(join(dir, 'a.txt'), 'two\n');
    git(dir, 'commit', '--quiet', '-am', 'edit');
    expect(fingerprint(dir)).not.toBe(before);
  });

  test('ignored files do not change it', () => {
    const dir = repo();
    writeFileSync(join(dir, '.gitignore'), 'out/\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '--quiet', '-m', 'ignore');
    const before = fingerprint(dir);
    spawnSync('mkdir', [join(dir, 'out')]);
    writeFileSync(join(dir, 'out', 'x.txt'), 'x\n');
    expect(fingerprint(dir)).toBe(before);
  });

  test('outside a git repository there is none', () => {
    expect(fingerprint(mkdtempSync(join(tmpdir(), 'check-fast-')))).toBeNull();
  });
});
