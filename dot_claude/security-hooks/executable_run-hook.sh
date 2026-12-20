#!/bin/bash
# Wrapper that hooks invoke to run the actual Bun script.
#
# Why: Claude Code may spawn hooks from environments where
# ~/.local/bin (mise itself) and mise's shim dir are NOT on PATH (GUI launch,
# daemon mode, login-less subprocess). Resolving mise / bun via a fixed,
# wrapper-controlled PATH is more robust than relying on the bare `mise`
# command resolving correctly.
#
# Usage:
#   run-hook.sh <script> [extra args...]

set -u

SCRIPT="${1:-}"

if [[ -z "$SCRIPT" ]]; then
  # Nothing to do — fail open to keep the originating tool unblocked.
  exit 0
fi

shift

# Prepend ~/.local/bin so `mise` resolves. Also include the user's
# PATH-as-it-was in case the wrapper is being run from a shell that already
# has things set up.
export PATH="$HOME/.local/bin:${PATH:-/usr/bin:/bin}"

# Find mise. Fall back gracefully so a missing mise doesn't break the hook.
MISE_BIN=""
if [[ -x "$HOME/.local/bin/mise" ]]; then
  MISE_BIN="$HOME/.local/bin/mise"
elif command -v mise >/dev/null 2>&1; then
  MISE_BIN="$(command -v mise)"
fi

if [[ -n "$MISE_BIN" ]]; then
  # プロジェクトの mise.toml はサンドボックスの中から書き換えられ、信頼されていなければ
  # mise ごと失敗してフックが黙って効かなくなるので、ホームを基準に解決する
  exec "$MISE_BIN" -C "$HOME" exec bun -- bun "$SCRIPT" "$@"
fi

# Last resort: any bun on PATH. Scripts only need a working bun.
if command -v bun >/dev/null 2>&1; then
  exec bun "$SCRIPT" "$@"
fi

# Bun is required for TS execution — no fallback available.
# Silently exit 0 to keep the originating tool unblocked.
exit 0
