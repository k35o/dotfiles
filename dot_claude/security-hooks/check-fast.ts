#!/usr/bin/env bun
/**
 * Stop に登録する。
 * Disable: ENABLE_CHECK_FAST=0
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

export type Memory = { passed: string | null; failures: number };

export type Manager = 'npm' | 'pnpm';

export type HookOutput =
  | { decision: 'block'; reason: string }
  | { systemMessage: string };

const SCRIPT = 'check:fast';
const MAX_FAILURES = 3;
const STATE_DIR = join(homedir(), '.cache', 'security-hooks', 'check-fast');

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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
  run: () => boolean;
}): { memory: Memory; output: HookOutput | null } {
  if (memory.passed === current) return { memory, output: null };
  if (run()) return { memory: { passed: current, failures: 0 }, output: null };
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
      reason: `${SCRIPT} が落ちました。${manager} run ${SCRIPT} を実行して出力を確かめ、直してください。`,
    },
  };
}

function readJson(path: string): unknown {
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

function runCheck(dir: string, manager: Manager): boolean {
  // 検査の出力はファイルのパスやコードを含み、Claude に指示として読ませないよう捨てる。
  // フックの PATH には mise の shim がないので、プロジェクトの npm・pnpm を mise exec で解決する。
  const result = spawnSync('mise', ['exec', '--', manager, 'run', SCRIPT], {
    cwd: dir,
    stdio: 'ignore',
  });
  return result.status === 0;
}

function main(): void {
  if (process.env['ENABLE_CHECK_FAST'] === '0') return;
  const dir = process.env['CLAUDE_PROJECT_DIR'];
  if (!dir || !declaresCheck(readJson(join(dir, 'package.json')))) return;
  const current = fingerprint(dir);
  if (current === null) return;
  const file = join(
    STATE_DIR,
    `${createHash('sha256').update(dir).digest('hex')}.json`,
  );
  const manager = managerOf(dir);
  const { memory, output } = settle({
    fingerprint: current,
    memory: parseMemory(readJson(file)),
    manager,
    run: () => runCheck(dir, manager),
  });
  mkdirSync(STATE_DIR, { recursive: true });
  writeFileSync(file, JSON.stringify(memory));
  if (output) process.stdout.write(JSON.stringify(output));
}

if (import.meta.main) {
  try {
    main();
  } catch {
    // fail open
  }
  process.exit(0);
}
