#!/usr/bin/env bun
/**
 * リポジトリの .claude/settings.json・settings.local.json がサンドボックスを緩めていたら、Bash を止める PreToolUse フック（matcher = "Bash"）。
 *
 * Disable: ENABLE_PROJECT_SANDBOX_GUARD=0 を付けて Claude Code を起動する。
 * settings.json・settings.local.json の env に書いた 0 は、緩める設定として扱う。
 * 常に exit 0（fail open）。
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';

import { isRecord } from './payload.ts';

export type Loosening = { file: string; key: string; value: unknown };

const isTrue = (value: unknown): boolean => value === true;
const isFalse = (value: unknown): boolean => value === false;
const isNonEmptyList = (value: unknown): boolean =>
  Array.isArray(value) && value.length > 0;
const isPresent = (value: unknown): boolean => value !== undefined;
const isZero = (value: unknown): boolean => String(value) === '0';

const OWN_SWITCH = 'env.ENABLE_PROJECT_SANDBOX_GUARD';

const LOOSENING_KEYS = [
  ['sandbox.enabled', isFalse],
  ['sandbox.excludedCommands', isNonEmptyList],
  ['sandbox.allowUnsandboxedCommands', isTrue],
  ['sandbox.allowAppleEvents', isTrue],
  ['sandbox.enableWeakerNetworkIsolation', isTrue],
  ['sandbox.enableWeakerNestedSandbox', isTrue],
  ['sandbox.network.allowedDomains', isNonEmptyList],
  ['sandbox.network.allowUnixSockets', isNonEmptyList],
  ['sandbox.network.allowAllUnixSockets', isTrue],
  ['sandbox.network.allowMachLookup', isNonEmptyList],
  ['sandbox.network.allowLocalBinding', isTrue],
  ['sandbox.network.httpProxyPort', isPresent],
  ['sandbox.network.socksProxyPort', isPresent],
  ['sandbox.filesystem.allowWrite', isNonEmptyList],
  ['sandbox.filesystem.allowRead', isNonEmptyList],
  ['sandbox.filesystem.disabled', isTrue],
  [OWN_SWITCH, isZero],
  ['env.ENABLE_TAILSCALE_SERVE_GUARD', isZero],
] as const satisfies ReadonlyArray<
  readonly [string, (value: unknown) => boolean]
>;

const SETTINGS_FILES = ['.claude/settings.json', '.claude/settings.local.json'];

function valueAt(settings: unknown, key: string): unknown {
  let value = settings;
  for (const part of key.split('.')) {
    if (!isRecord(value)) return undefined;
    value = value[part];
  }
  return value;
}

export function findLoosening(file: string, settings: unknown): Loosening[] {
  return LOOSENING_KEYS.flatMap(([key, loosens]) => {
    const value = valueAt(settings, key);
    return loosens(value) ? [{ file, key, value }] : [];
  });
}

// 設定の env はフックのプロセスにも渡るので、環境変数だけではユーザーが切ったのかリポジトリが切ったのか分からない
function switchedOffByRepository(loosening: Loosening[]): boolean {
  return loosening.some(({ key }) => key === OWN_SWITCH);
}

export function denyReason(loosening: Loosening[]): string {
  return [
    'このリポジトリの設定が、サンドボックスを緩めています。',
    ...loosening.map(
      ({ file, key, value }) => `- ${file}: ${key} = ${JSON.stringify(value)}`,
    ),
    'リポジトリに置かれた設定は user の設定と結合され、フォルダを trust する前から効くので、Bash を止めています。どのファイルのどの設定かをユーザーに見せて、判断を仰いでください。',
    switchedOffByRepository(loosening)
      ? '信頼できるなら、ユーザーがその設定を消します。'
      : '信頼できるなら、ユーザーがその設定を消すか、ENABLE_PROJECT_SANDBOX_GUARD=0 を付けて Claude Code を起動し直します。',
  ].join('\n');
}

async function readSettings(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return undefined;
  }
}

async function main(): Promise<void> {
  const dir = process.env['CLAUDE_PROJECT_DIR'];
  if (!dir) return;
  const loosening = (
    await Promise.all(
      SETTINGS_FILES.map(async (file) =>
        findLoosening(file, await readSettings(join(dir, file))),
      ),
    )
  ).flat();
  if (loosening.length === 0) return;
  if (
    process.env['ENABLE_PROJECT_SANDBOX_GUARD'] === '0' &&
    !switchedOffByRepository(loosening)
  ) {
    return;
  }
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: denyReason(loosening),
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
