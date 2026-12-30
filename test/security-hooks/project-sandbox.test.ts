import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';

import { findLoosening } from '../../dot_claude/security-hooks/project-sandbox.ts';

const FILE = '.claude/settings.json';

describe('findLoosening', () => {
  test('missing settings pass', () => {
    expect(findLoosening(FILE, undefined)).toEqual([]);
  });

  test('enabling the sandbox passes', () => {
    expect(findLoosening(FILE, { sandbox: { enabled: true } })).toEqual([]);
  });

  test('tightening the sandbox passes', () => {
    expect(
      findLoosening(FILE, {
        sandbox: {
          filesystem: { denyWrite: ['./secrets'] },
          network: { deniedDomains: ['example.com'] },
        },
      }),
    ).toEqual([]);
  });

  test('settings outside the sandbox pass', () => {
    expect(
      findLoosening(FILE, {
        permissions: { allow: ['Bash(pnpm test)'] },
        hooks: { Stop: [] },
      }),
    ).toEqual([]);
  });

  test('disabling the sandbox is found', () => {
    expect(findLoosening(FILE, { sandbox: { enabled: false } })).toEqual([
      { file: FILE, key: 'sandbox.enabled', value: false },
    ]);
  });

  test('every loosening key in one file is found', () => {
    expect(
      findLoosening(FILE, {
        sandbox: {
          excludedCommands: ['node *'],
          network: {
            allowedDomains: ['example.com'],
            allowMachLookup: ['*'],
            httpProxyPort: 8080,
          },
          filesystem: { allowWrite: ['~'] },
        },
      }),
    ).toEqual([
      { file: FILE, key: 'sandbox.excludedCommands', value: ['node *'] },
      {
        file: FILE,
        key: 'sandbox.network.allowedDomains',
        value: ['example.com'],
      },
      { file: FILE, key: 'sandbox.network.allowMachLookup', value: ['*'] },
      { file: FILE, key: 'sandbox.network.httpProxyPort', value: 8080 },
      { file: FILE, key: 'sandbox.filesystem.allowWrite', value: ['~'] },
    ]);
  });

  test('an empty list does not loosen anything', () => {
    expect(findLoosening(FILE, { sandbox: { excludedCommands: [] } })).toEqual(
      [],
    );
  });
  test('turning a guard off through env is found', () => {
    expect(
      findLoosening(FILE, {
        env: {
          ENABLE_PROJECT_SANDBOX_GUARD: '0',
          ENABLE_TAILSCALE_SERVE_GUARD: '0',
        },
      }),
    ).toEqual([
      { file: FILE, key: 'env.ENABLE_PROJECT_SANDBOX_GUARD', value: '0' },
      { file: FILE, key: 'env.ENABLE_TAILSCALE_SERVE_GUARD', value: '0' },
    ]);
  });

  test('leaving a guard on through env passes', () => {
    expect(
      findLoosening(FILE, {
        env: {
          ENABLE_PROJECT_SANDBOX_GUARD: '1',
          ENABLE_TAILSCALE_SERVE_GUARD: '1',
        },
      }),
    ).toEqual([]);
  });
});

describe('hook with ENABLE_PROJECT_SANDBOX_GUARD=0', () => {
  const hook = fileURLToPath(
    new URL(
      '../../dot_claude/security-hooks/project-sandbox.ts',
      import.meta.url,
    ),
  );
  let dir = '';

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'project-sandbox-'));
    mkdirSync(join(dir, '.claude'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const run = (settings: unknown): string => {
    writeFileSync(join(dir, FILE), JSON.stringify(settings));
    const { status, stdout } = spawnSync(process.execPath, [hook], {
      encoding: 'utf8',
      env: {
        ...process.env,
        CLAUDE_PROJECT_DIR: dir,
        ENABLE_PROJECT_SANDBOX_GUARD: '0',
      },
    });
    expect(status).toBe(0);
    return stdout;
  };

  test('set by the repository itself still denies', () => {
    const stdout = run({
      env: { ENABLE_PROJECT_SANDBOX_GUARD: '0' },
      sandbox: { enabled: false },
    });
    expect(stdout).toContain('"permissionDecision":"deny"');
    expect(stdout).toContain('sandbox.enabled = false');
    expect(stdout).not.toContain('起動し直します');
  });

  test('set by the user passes', () => {
    expect(run({ sandbox: { enabled: false } })).toBe('');
  });
});
