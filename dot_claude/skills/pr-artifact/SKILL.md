---
name: pr-artifact
description: k35oのリポジトリのPRで、ui-compareのBefore/Afterレポート、大きな変更の計画、実際に確かめた動作確認の結果をArtifactsタブに載せるときに使う。見た目が変わるPRや大きな変更のPRを作ったとき、レビュー対応でpushし直したとき、「PRにartifactを載せて」「Before/AfterをPRに付けて」「動作確認の結果をPRに残して」と言われたときにも使う。k35o以外のリポジトリのPRや、Claude DesktopのArtifacts、GitHub Actionsのartifactには使わない。
---

# PR Artifact

PRのArtifactsタブに文書を載せる。PR本文には最終的な状態の要約だけを書き、Before/After、計画、動作確認の中身はartifactに置く。

使うのはk35oのリポジトリのPRだけにする。ほかのリポジトリでは、Before/Afterの画像をPR本文に載せる。

## 載せるもの

| 名前           | 載せるPR                                   | 中身                                       |
| -------------- | ------------------------------------------ | ------------------------------------------ |
| `見た目の比較` | 見た目が変わるPRすべて                     | `.ui-compare/<id>/report.html`（HTML文書） |
| `計画`         | 本文を見出しで書く大きな変更               | 合意した最終の計画（Markdown）             |
| `動作確認`     | そのターンでコマンドを実行して確かめたとき | 確かめた結果（Markdown）                   |

名前はこの3つに固定する。PR本文が英語のリポジトリでは`Visual comparison`、`Plan`、`Verification`にする。`publish`は同じ名前の自分のartifactを新しい版で上書きするので、名前を変えると古いartifactが残って並ぶ。

ui-compareを使えなかった見た目の変更では、スクリーンショットをMarkdownにまとめ、`--attach`で画像を添付して`見た目の比較`に載せる。

## 過程は載せない

publishした版は、あとで上書きしても版の履歴に残り、誰でも読める。下書き、途中の失敗、やり直しの経緯は一度もpublishしない。

- 計画は、合意が済んだ最終版だけを載せる。
- 動作確認には、最後に通した実行の結果だけを書く。失敗して直した経緯は書かない。
- ui-compareは、同じrun idで最後に実行した`after`のレポートを載せる。

## 載せる手順

1. pushを済ませてからpublishする。artifactはその時点のPRのheadコミットに紐付き、あとからpushすると既定の一覧から消える。計画はコードの版に依らないので、`--commit ''`で紐付けずに載せ、pushしても一覧に残す。
2. 載せるファイルと画像をすべて開き、個人情報、秘密、ユーザー名を含む絶対パスが入っていないか確かめる。k35oのリポジトリはすべてpublicで、artifactも誰でも読める。
3. 載せる。

   ```bash
   gh-pr-artifact publish <PR番号> '.ui-compare/<id>/report.html#見た目の比較'
   gh-pr-artifact publish <PR番号> 'plan.md#計画' --commit ''
   gh-pr-artifact publish <PR番号> 'verification.md#動作確認' --attach ./after.png
   ```

4. pushしたら、新しいコミットで確かめ直した`見た目の比較`と`動作確認`を、同じ名前でpublishし直す。確かめ直していない結果は新しいコミットに付け替えず、古いコミットに紐付いたまま一覧から消えるのに任せる。計画は、中身が変わったときだけpublishし直す。

## 動作確認の書き方

PR本文と同じ言語で書き、日本語ならですます調にする。冒頭に「コミット`<短いSHA>`の時点で確かめた結果です。」と時点を書き、項目と結果を表にまとめる。続けて項目ごとに、実行したコマンドと出力を`console`のコードブロックで載せる。手本は[gh-pr-artifactを入れたPRの動作確認](https://github.com/k35o/dotfiles/pull/152/artifacts/1)にある。

## Gotcha

- `gh pr-artifact`では動かない。miseで入れた拡張はghから見つからないので、`gh-pr-artifact`を直接呼ぶ。`gh issue artifact`はPRを断る。
- 名前に`/`や括弧は使えない。数字だけの名前は、`edit`と`delete`でartifactの番号と読まれる。
- 同じ名前のまま型は変えられない。HTMLで作った`見た目の比較`にMarkdownをpublishすると失敗する。
- 秘密や個人情報を載せてしまったら、上書きしても版の履歴に残る。`gh-pr-artifact delete <PR番号> <名前> --yes`でartifactごと消し、消したことをユーザーに伝える。消したartifactは戻せない。
- Desktopでui-compareのペインが開いていると、`ui-compare after`は`report.html`を書かず、`Report:  shown in the ui-compare pane in Claude Code`と出す。このときは載せるファイルが無い。ペインの判定を外して書かせるような回避はせず、`見た目の比較`を載せられないことをユーザーに伝える。
