#!/usr/bin/env bun
/**
 * Stop に登録する。
 * Disable: ENABLE_CHECK_FAST=0
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { text } from 'node:stream/consumers';
import { URL } from 'node:url';

export type Memory = { passed: string | null; failures: number };

export type Manager = 'npm' | 'pnpm';

export type HookOutput =
  | { decision: 'block'; reason: string }
  | { systemMessage: string };

export type Outcome = 'passed' | 'failed' | 'no-sandbox';

export type SandboxSettings = {
  network: { allowedDomains: string[]; deniedDomains: string[] };
  filesystem: {
    denyRead: string[];
    allowWrite: string[];
    denyWrite: string[];
  };
};

const SCRIPT = 'check:fast';
const MAX_FAILURES = 3;
const STATE_DIR = join(homedir(), '.cache', 'security-hooks', 'check-fast');
const CLAUDE_SETTINGS = new URL('../settings.json', import.meta.url);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function sandboxSettings(
  claudeSettings: unknown,
  tempDir: string,
): SandboxSettings {
  const permissions = isRecord(claudeSettings)
    ? claudeSettings['permissions']
    : undefined;
  const deny = isRecord(permissions) ? permissions['deny'] : undefined;
  const denyRead = (Array.isArray(deny) ? deny : []).flatMap((rule) => {
    const path =
      typeof rule === 'string' ? /^Read\((.+)\)$/.exec(rule)?.[1] : undefined;
    return path === undefined ? [] : [path.replace(/\/\*\*$/, '')];
  });
  return {
    network: { allowedDomains: [], deniedDomains: [] },
    filesystem: {
      denyRead,
      allowWrite: ['.', tempDir],
      denyWrite: ['.claude/settings.json', '.claude/settings.local.json'],
    },
  };
}

export function declaresCheck(packageJson: unknown): boolean {
  if (!isRecord(packageJson)) return false;
  const { scripts } = packageJson;
  return isRecord(scripts) && typeof scripts[SCRIPT] === 'string';
}

export function managerOf(dir: string): Manager {
  return existsSync(join(dir, 'package-lock.json')) ? 'npm' : 'pnpm';
}

function git(dir: string, args: string[], input?: string): string | null {
  const result = spawnSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    input,
    maxBuffer: 512 * 1024 * 1024,
  });
  return result.status === 0 ? result.stdout : null;
}

// CLAUDE_PROJECT_DIR は worktree のセッションでも元のチェックアウトを指すので、フックに渡る cwd から作業ツリーを求める
export function workTreeOf(payload: string): string | null {
  let value: unknown;
  try {
    value = JSON.parse(payload);
  } catch {
    return null;
  }
  const cwd = isRecord(value) ? value['cwd'] : undefined;
  if (typeof cwd !== 'string' || cwd === '') return null;
  return git(cwd, ['rev-parse', '--show-toplevel'])?.trim() || null;
}

export function fingerprint(dir: string): string | null {
  const head = git(dir, ['rev-parse', 'HEAD']);
  if (head === null) return null;
  const diff = git(dir, ['diff', 'HEAD', '--binary']) ?? '';
  const untracked =
    git(dir, ['ls-files', '--others', '--exclude-standard', '-z']) ?? '';
  const paths = untracked.split('\0').filter((path) => path !== '');
  const blobs =
    paths.length > 0
      ? (git(dir, ['hash-object', '--stdin-paths'], paths.join('\n')) ?? '')
      : '';
  return createHash('sha256')
    .update(head)
    .update(diff)
    .update(untracked)
    .update(blobs)
    .digest('hex');
}

export function settle({
  fingerprint: current,
  memory,
  manager,
  run,
}: {
  fingerprint: string;
  memory: Memory;
  manager: Manager;
  run: () => Outcome;
}): { memory: Memory; output: HookOutput | null } {
  if (memory.passed === current) return { memory, output: null };
  const outcome = run();
  if (outcome === 'passed') {
    return { memory: { passed: current, failures: 0 }, output: null };
  }
  if (outcome === 'no-sandbox') {
    return {
      memory,
      output: {
        systemMessage: `srt（sandbox-runtime）が見つからないので、${SCRIPT} を動かしませんでした。サンドボックスの外では動かしません。mise install で srt を入れてください。`,
      },
    };
  }
  const failures = memory.failures + 1;
  if (failures >= MAX_FAILURES) {
    return {
      memory: { passed: memory.passed, failures: 0 },
      output: {
        systemMessage: `${SCRIPT} が${MAX_FAILURES}回続けて落ちたので、Claude への差し戻しをやめました。マージする前に ${manager} run ${SCRIPT} を確かめてください。`,
      },
    };
  }
  return {
    memory: { passed: memory.passed, failures },
    output: {
      decision: 'block',
      reason: `${SCRIPT} が落ちました。${manager} run ${SCRIPT} を実行して出力を確かめ、直してください。このフックは ${SCRIPT} を、通信なし・書き込みは作業ツリーと一時ディレクトリだけのサンドボックスで動かしています。`,
    },
  };
}

function readJson(path: string | URL): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function parseMemory(value: unknown): Memory {
  if (!isRecord(value)) return { passed: null, failures: 0 };
  const { passed, failures } = value;
  return {
    passed: typeof passed === 'string' ? passed : null,
    failures: typeof failures === 'number' ? failures : 0,
  };
}

function runCheck(dir: string, manager: Manager): Outcome {
  const tempDir = mkdtempSync(join(tmpdir(), 'check-fast-'));
  try {
    const settings = join(tempDir, 'srt-settings.json');
    writeFileSync(
      settings,
      JSON.stringify(sandboxSettings(readJson(CLAUDE_SETTINGS), tempDir)),
    );
    // 検査の出力はファイルのパスやコードを含み、Claude に指示として読ませないよう捨てる。
    // フックの PATH には mise の shim がないので、プロジェクトの npm・pnpm を mise exec で解決する。
    // srt は中の TMPDIR を CLAUDE_CODE_TMPDIR（なければ作られていない /tmp/claude）にするので、作った一時フォルダを渡す。
    const result = spawnSync(
      'srt',
      [
        '--settings',
        settings,
        '--',
        'mise',
        'exec',
        '--',
        manager,
        'run',
        SCRIPT,
      ],
      {
        cwd: dir,
        stdio: 'ignore',
        // npm pack は既定のキャッシュ（~/.npm）に書けないと落ちるので、キャッシュも一時フォルダに置く
        env: {
          ...process.env,
          CLAUDE_CODE_TMPDIR: tempDir,
          npm_config_cache: join(tempDir, 'npm'),
        },
      },
    );
    if (result.error) return 'no-sandbox';
    return result.status === 0 ? 'passed' : 'failed';
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  if (process.env['ENABLE_CHECK_FAST'] === '0') return;
  const dir = workTreeOf(await text(process.stdin));
  if (dir === null || !declaresCheck(readJson(join(dir, 'package.json'))))
    return;
  const current = fingerprint(dir);
  if (current === null) return;
  const file = join(
    STATE_DIR,
    `${createHash('sha256').update(dir).digest('hex')}.json`,
  );
  const manager = managerOf(dir);
  mkdirSync(STATE_DIR, { recursive: true });
  const { memory, output } = settle({
    fingerprint: current,
    memory: parseMemory(readJson(file)),
    manager,
    run: () => runCheck(dir, manager),
  });
  writeFileSync(file, JSON.stringify(memory));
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
