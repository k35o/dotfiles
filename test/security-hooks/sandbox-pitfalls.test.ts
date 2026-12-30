import { describe, expect, test } from 'bun:test';

import {
  denyReason,
  findPitfall,
  loadExcludedCommands,
  scanCommands,
} from '../../dot_claude/security-hooks/sandbox-pitfalls.ts';

const excluded = await loadExcludedCommands();

describe('loadExcludedCommands', () => {
  test('reads the excluded commands from settings.json', () => {
    expect(excluded).toContain('chezmoi *');
    expect(excluded).toContain('gh *');
    expect(excluded).toContain('tailscale serve *');
  });
});

describe('scanCommands', () => {
  test('splits on && || ; | & and newlines', () => {
    expect(
      scanCommands('a && b || c; d | e & f\ng').map(({ text }) => text),
    ).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
  });

  test('keeps separators inside quotes', () => {
    expect(
      scanCommands(`git commit -m "a && b" && echo 'c; d'`).map(
        ({ text }) => text,
      ),
    ).toEqual(['git commit -m "a && b"', "echo 'c; d'"]);
  });

  test('keeps 2>&1 in one command without marking a redirect', () => {
    expect(scanCommands('gh pr view 1 2>&1')).toEqual([
      {
        text: 'gh pr view 1 2>&1',
        command: 'gh pr view 1 2>&1',
        nested: [],
        syntax: [],
      },
    ]);
  });

  test('keeps a pipe inside $( ) in one command', () => {
    expect(
      scanCommands('gh pr view $(git branch | head -1)').map(
        ({ text }) => text,
      ),
    ).toEqual(['gh pr view $(git branch | head -1)']);
  });

  test('keeps separators and quotes inside backticks in one command', () => {
    expect(
      scanCommands('echo "`a | b "c"; d`" && e').map(({ text }) => text),
    ).toEqual(['echo "`a | b "c"; d`"', 'e']);
  });

  test('skips heredoc bodies', () => {
    expect(
      scanCommands("git commit -F - <<'EOF'\nfix: a; b\nEOF\necho done").map(
        ({ text }) => text,
      ),
    ).toEqual(["git commit -F - <<'EOF'", 'echo done']);
  });

  test('does not skip the lines after a here-string', () => {
    expect(scanCommands('cat <<< x\necho a').map(({ text }) => text)).toEqual([
      'cat <<< x',
      'echo a',
    ]);
  });

  test('drops comments, even with an apostrophe', () => {
    expect(
      scanCommands("# don't stop\nls a # it's here\necho b").map(
        ({ text }) => text,
      ),
    ).toEqual(['ls a', 'echo b']);
  });

  test('a ) or a quote in a heredoc does not end $( )', () => {
    expect(
      scanCommands(
        `git commit -m "$(cat <<'EOF'\ndon't: a) b\nEOF\n)" && echo c`,
      ).map(({ text }) => text),
    ).toEqual([`git commit -m "$(cat <<'EOF'\ndon't: a) b\nEOF\n)"`, 'echo c']);
  });

  test('treats $( ) in single quotes as text', () => {
    expect(scanCommands("gh api -f q='$(x)'")[0]?.syntax).toEqual([]);
  });
});

describe('findPitfall', () => {
  test('excluded command alone passes', () => {
    expect(findPitfall('gh pr view 1', excluded)).toBeNull();
  });

  test('excluded command with 2>&1 passes', () => {
    expect(findPitfall('gh pr view 1 2>&1', excluded)).toBeNull();
  });

  test('chain of excluded commands only passes', () => {
    expect(findPitfall('gh pr view 1 && gh pr checks 1', excluded)).toBeNull();
  });

  test('sandboxed commands only pass', () => {
    expect(findPitfall('cd /repo && pnpm test | tail', excluded)).toBeNull();
  });

  test('command that only shares the prefix passes', () => {
    expect(findPitfall('cd /repo && ghq list', excluded)).toBeNull();
  });

  test('cd before gh is blocked', () => {
    expect(findPitfall('cd /repo && gh pr view 1', excluded)).toEqual({
      kind: 'stays-inside',
      excluded: 'gh pr view 1',
      others: ['cd /repo'],
      syntax: [],
    });
  });

  test('pipe after gh is blocked', () => {
    expect(findPitfall('gh pr list | jq .', excluded)).toEqual({
      kind: 'stays-inside',
      excluded: 'gh pr list',
      others: ['jq .'],
      syntax: [],
    });
  });

  test('redirect to /dev/null is blocked', () => {
    expect(findPitfall('gh pr view 1 2>/dev/null', excluded)).toEqual({
      kind: 'stays-inside',
      excluded: 'gh pr view 1 2>/dev/null',
      others: [],
      syntax: ['redirect'],
    });
  });

  test('PR body through $(cat <<EOF) is blocked', () => {
    expect(
      findPitfall(
        `gh pr create --body "$(cat <<'EOF'\nfix: a\n\nbody\nEOF\n)"`,
        excluded,
      ),
    ).toEqual({
      kind: 'stays-inside',
      excluded: `gh pr create --body "$(cat <<'EOF'\nfix: a\n\nbody\nEOF\n)"`,
      others: [],
      syntax: ['substitution'],
    });
  });

  test('subshell around an excluded command is blocked', () => {
    expect(findPitfall('(tailscale status)', excluded)).toEqual({
      kind: 'stays-inside',
      excluded: '(tailscale status)',
      others: [],
      syntax: ['subshell'],
    });
  });

  test('diff with process substitution is blocked', () => {
    expect(findPitfall('diff <(git show main:a) a', excluded)).toEqual({
      kind: 'diff-without-files',
      diff: 'diff <(git show main:a) a',
    });
  });

  test('diff reading stdin is blocked', () => {
    expect(findPitfall('git show main:a | diff - a', excluded)).toEqual({
      kind: 'diff-without-files',
      diff: 'diff - a',
    });
  });

  test('diff between files passes', () => {
    expect(findPitfall('diff a b', excluded)).toBeNull();
  });

  test('git diff with process substitution passes', () => {
    expect(
      findPitfall('git diff --no-index <(echo a) <(echo b)', excluded),
    ).toBeNull();
  });

  test.each([
    ['assignment', 'PR=$(gh pr view 1)', 'substitution'],
    ['double quotes', 'echo "$(gh pr view 1)"', 'substitution'],
    ['nested $( )', 'echo "$(echo "$(gh pr view 1)")"', 'substitution'],
    ['process substitution', 'cat <(gh pr view 1)', 'process-substitution'],
    ['backticks', 'PR=`gh pr view 1`', 'substitution'],
    ['backticks in double quotes', 'echo "a `gh pr view 1` b"', 'substitution'],
    ['nested backticks', 'echo `echo \\`gh pr view 1\\``', 'substitution'],
    ['backticks in $( )', 'echo $(echo `gh pr view 1`)', 'substitution'],
    ['$( ) in backticks', 'echo `echo $(gh pr view 1)`', 'substitution'],
  ] as const)('gh inside %s is blocked', (_, command, syntax) => {
    expect(findPitfall(command, excluded)).toEqual({
      kind: 'stays-inside',
      excluded: 'gh pr view 1',
      others: [],
      syntax: [syntax],
    });
  });

  test('only commands outside the substitution are listed as others', () => {
    expect(findPitfall('PR=$(gh pr view 1); echo $PR', excluded)).toEqual({
      kind: 'stays-inside',
      excluded: 'gh pr view 1',
      others: ['echo $PR'],
      syntax: ['substitution'],
    });
  });

  test.each([
    ['for', 'for i in 1 2; do gh pr view 1; done', ['for i in 1 2', 'done']],
    ['if', 'if gh pr view 1; then ls; fi', ['then ls', 'fi']],
    [
      'while',
      'while read i; do gh pr view 1; done < f',
      ['while read i', 'done < f'],
    ],
    ['!', '! gh pr view 1', []],
  ])('gh under %s is blocked', (_, command, others) => {
    expect(findPitfall(command, excluded)).toEqual({
      kind: 'stays-inside',
      excluded: 'gh pr view 1',
      others,
      syntax: ['control-flow'],
    });
  });

  test('backticks in double quotes are blocked', () => {
    expect(
      findPitfall('gh pr comment 1 --body "a `b` c"', excluded),
    ).toMatchObject({ syntax: ['substitution'] });
  });

  test('gh after an escaped space and # is blocked', () => {
    expect(findPitfall('echo \\ #; gh pr view 1', excluded)).toMatchObject({
      excluded: 'gh pr view 1',
      others: ['echo \\ #'],
    });
  });

  test('gh after a here-string is blocked', () => {
    expect(findPitfall('cat <<< x\ngh pr view 1', excluded)).toMatchObject({
      excluded: 'gh pr view 1',
      others: ['cat <<< x'],
    });
  });

  test.each([
    ['a comment above gh', '# PR を見る\ngh pr view 1'],
    ['a comment with an apostrophe above gh', "# don't edit\ngh pr view 1"],
    [
      'gh in a heredoc commit message',
      `git commit -m "$(cat <<'EOF'\nfix: a\n\ngh pr view 1\nEOF\n)"`,
    ],
    ['# inside quotes', 'gh pr create --title "a #b" --body-file x'],
    ['arithmetic', 'echo $((1+2)) && ls'],
    ['the length of an array', `echo \${#arr[@]}; ls`],
    ['escaped backticks', 'gh pr comment 1 --body "a \\`b\\` c"'],
    ['gh in escaped backticks', 'echo "a \\`gh pr view 1\\` c"'],
    ['gh in single-quoted backticks', "echo 'a `gh pr view 1` c'"],
  ])('%s passes', (_, command) => {
    expect(findPitfall(command, excluded)).toBeNull();
  });
});

describe('denyReason', () => {
  test('names the other commands and the syntax that keep it inside', () => {
    expect(
      denyReason({
        kind: 'stays-inside',
        excluded: 'gh pr list',
        others: ['cd /repo', 'jq .'],
        syntax: ['redirect'],
      }).split('\n')[0],
    ).toBe(
      '`gh pr list` は sandbox.excludedCommands に入っていますが、この呼び出しは丸ごとサンドボックスの中で動きます（ほかのコマンド（`cd /repo`、`jq .`）と同じ呼び出しにある、2>&1 以外のリダイレクトやヒアドキュメントを含む）。',
    );
  });
});
