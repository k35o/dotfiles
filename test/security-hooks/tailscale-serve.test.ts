import { describe, expect, test } from 'bun:test';

import { findDisallowedServe } from '../../dot_claude/security-hooks/tailscale-serve.ts';

describe('findDisallowedServe', () => {
  test.each([
    'tailscale serve --bg 5287',
    'tailscale serve status',
    'tailscale serve status --json',
    'tailscale serve status 2>&1',
    'tailscale serve --bg 5287 2>&1',
    'tailscale serve --https=443 off',
    'tailscale serve reset',
    'tailscale serve --help',
    'tailscale serve',
    'tailscale status --json',
    'pnpm exec vite dev --host 127.0.0.1 --port 5287',
  ])('%s passes', (command) => {
    expect(findDisallowedServe(command)).toBeNull();
  });

  test.each([
    ['serving a directory', 'tailscale serve --bg /Users/me'],
    ['serving a file', 'tailscale serve --bg ./dist/index.html'],
    ['proxying to another host', 'tailscale serve --bg http://10.0.0.2:80'],
    ['exposing raw TCP', 'tailscale serve --tcp 22 22'],
    ['setting a path', 'tailscale serve --bg --set-path /docs 5287'],
    ['a port with extra flags', 'tailscale serve --bg 5287 --yes'],
  ])('%s is blocked', (_, command) => {
    expect(findDisallowedServe(command)).toBe(command);
  });

  test('a disallowed serve after another command is found', () => {
    expect(findDisallowedServe('tailscale status; tailscale serve /')).toBe(
      'tailscale serve /',
    );
  });

  test('a disallowed serve after a here-string is found', () => {
    expect(findDisallowedServe('cat <<< x\ntailscale serve /etc')).toBe(
      'tailscale serve /etc',
    );
  });
});
