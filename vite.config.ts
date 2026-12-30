import { base, fmt } from '@k8o/oxc-config';
import { defineConfig } from 'vite-plus';

export default defineConfig({
  fmt: {
    ...fmt,
    ignorePatterns: [
      'dot_claude/skills/**',
      // fnox が自動生成・追記するため整形対象から除外（vp と書式がブレる）
      'dot_config/fnox/config.toml',
      // chezmoi の modify テンプレートで、拡張子は展開先に合わせた .json だが中身は Go テンプレート
      'dot_docker/modify_config.json',
    ],
  },
  lint: {
    extends: [base],
    options: {
      reportUnusedDisableDirectives: 'error',
    },
  },
  staged: {
    '*.{js,ts,cjs,mjs,jsx,tsx,json,jsonc,yaml,yml,css,html,md}':
      'vp check --fix',
  },
});
