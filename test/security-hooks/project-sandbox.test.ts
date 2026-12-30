import { describe, expect, test } from 'bun:test';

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
});
