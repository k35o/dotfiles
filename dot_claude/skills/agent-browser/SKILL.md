---
name: agent-browser
description: ブラウザを自動で操作するときや、画面の見た目と動きを確かめるときに使う。Webページの操作、スクレイピング、フォーム入力、スクリーンショットの取得、E2Eテストのような確認をagent-browser（Rust製のヘッドレスブラウザCLI）で行う。
---

# agent-browser

mise で入れてある。コマンドは記憶に頼らず、最初に CLI に同梱されたガイドを読む。CLI と同じ版なので、書き方が変わっても食い違わない。

```bash
agent-browser skills get core          # 基本の流れ（snapshot と @ref、操作、待機、スクリーンショット）
agent-browser skills get core --full   # 全コマンドのリファレンスとテンプレート
agent-browser skills list              # Electron・dogfood など用途別のガイド
```
