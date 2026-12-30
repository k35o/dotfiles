import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const STATE_DIR = join(homedir(), '.cache', 'security-hooks', 'stop');
const KEEP_MS = 24 * 60 * 60 * 1000;

function removeOld(dir: string): void {
  const now = Date.now();
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    // 並んで動くほかの Stop フックが、読んだあとに消していることがある
    const stat = statSync(path, { throwIfNoEntry: false });
    if (stat && now - stat.mtimeMs > KEEP_MS) rmSync(path, { force: true });
  }
}

/**
 * Stop の差し戻しを、フックごとに1ターン1回までにする。
 *
 * stop_hook_active はどのフックが差し戻しても true になるので、それだけで通すと、
 * ほかのフックが差し戻したあとの回答を一度も見ないまま終わる。
 */
export function oncePerTurn<T>(
  hook: string,
  payload: { session_id?: string; stop_hook_active?: boolean },
  decide: () => T | null,
  dir = STATE_DIR,
): T | null {
  const session = createHash('sha256')
    .update(payload.session_id ?? '')
    .digest('hex');
  const marker = join(dir, `${hook}-${session}`);
  if (!payload.stop_hook_active) rmSync(marker, { force: true });
  else if (existsSync(marker)) return null;

  const output = decide();
  if (output === null) return null;
  // 印を書けないまま差し戻すと、書き直しのたびに止め続ける。先に書いて、失敗したら例外のまま通す
  mkdirSync(dir, { recursive: true });
  removeOld(dir);
  writeFileSync(marker, '');
  return output;
}
