#!/usr/bin/env bash
# 文章レビューの機械的に検出できる項目を洗い出す。
# 使い方: check.sh <file>
set -u

FILE="${1:?usage: check.sh <file>}"
# コードを空にし、行番号は元のファイルのまま残す
PROSE=$(awk '/^[[:space:]]*```[^`]*$/{f=!f;print "";next} f{print "";next} {gsub(/`[^`]*`/,"``"); print}' "$FILE")
WORDS="$(dirname "${BASH_SOURCE[0]}")/../references/words.tsv"

section() { printf '\n## %s\n' "$1"; }

section '(1) 太字（中身のない強調・ラベル型の候補）'
rg -n '\*\*[^*]+\*\*' <<<"$PROSE" || true

section '(2) ラベル型リスト（- **ラベル**: …）'
rg -n '^\s*[-*+]\s+\*\*[^*]+\*\*\s*[:：]' <<<"$PROSE" || true

section '(3) 英語（英数字）と日本語の間のスペース'
rg -n '[A-Za-z0-9] [ぁ-んァ-ヶー一-龥]|[ぁ-んァ-ヶー一-龥] [A-Za-z0-9]' <<<"$PROSE" || true

section '(4) 全角英数、emダッシュ、語並列の中黒（固有名詞内の中黒は除外して判断）'
rg -n '[Ａ-Ｚａ-ｚ０-９]|──|—|[ぁ-ん一-龥]・[ぁ-ん一-龥]' <<<"$PROSE" || true

section '(5) 読点が4つ以上の一文'
awk '{m=split($0,s,"。"); for(i=1;i<=m;i++){t=s[i]; n=gsub(/、/,"&",t); if(n>=4) printf "%d: 読点%d: %s\n",NR,n,s[i]}}' <<<"$PROSE"

section '(6) 漢字が7文字以上連続'
rg -n '[一-龥]{7,}' <<<"$PROSE" || true

section '(7) 文体混在の手がかり（両方1以上なら該当文を目視。だ。は誤検出あり）'
printf 'ですます: %s\n' "$(rg -c '(です|ます)。' <<<"$PROSE" || echo 0)"
printf 'である/だ: %s\n' "$(rg -c '(である|だ)。' <<<"$PROSE" || echo 0)"

section '(8) 言い換える語（引用の中なら違反にしない）'
tail -n +2 "$WORDS" | while IFS=$'\t' read -r pattern replacement; do
  rg -n -o -P -e "$pattern" <<<"$PROSE" | while IFS= read -r hit; do
    printf '%s → %s\n' "$hit" "$replacement"
  done
done

section '(9) 地の文の体言止め（漢字かカタカナに「。」が続く文。箇条書き、見出し、表、引用の行は除く）'
awk '/^[[:space:]]*([-*+>|#]|[0-9]+\.)/{next} {print NR":"$0}' <<<"$PROSE" | rg '[一-龥ァ-ヶー]。' || true

section '(10) 文と段落の長さの単調さ（ばらつき＝標準偏差÷平均。何も出なければ問題なし）'
# macOS の awk は UTF-8 でも length をバイト数で返すので、2バイト目以降を消して文字数にする
LC_ALL=C awk '
  function chars(t) { gsub(/[\200-\277]/, "", t); return length(t) }
  function cv(n, sum, sq) { return sqrt(sq / n - (sum / n) ^ 2) / (sum / n) }
  function paragraph() { if (inp > 0) { p++; ps += inp; pq += inp * inp }; inp = 0 }
  /^[[:space:]]*$/ { paragraph(); next }
  /^[[:space:]]*([-*+>|#<]|[0-9]+\.)/ { next }
  {
    m = split($0, s, "。")
    for (i = 1; i < m; i++) { l = chars(s[i]); n++; sum += l; sq += l * l; inp++ }
  }
  END {
    paragraph()
    if (n >= 8 && cv(n, sum, sq) < 0.25)
      printf "文の長さがそろっている: %d文、平均%d字、ばらつき%.2f（0.25未満）\n", n, sum / n, cv(n, sum, sq)
    if (p >= 5 && ps > p && cv(p, ps, pq) < 0.15)
      printf "段落の文の数がそろっている: %d段落、平均%.1f文、ばらつき%.2f（0.15未満）\n", p, ps / p, cv(p, ps, pq)
  }' <<<"$PROSE"

section '(11) 「ではなく」の多用（3回以上、かつ文の5%超）'
awk '
  /^[[:space:]]*([>|#]|$)/ { next }
  {
    m = split($0, s, "。")
    for (i = 1; i <= m; i++) {
      if (s[i] ~ /^[[:space:]]*$/) continue
      n++
      if (s[i] ~ /(では|じゃ)なく/) { hit++; lines = lines sprintf("%d: %s\n", NR, s[i]) }
    }
  }
  END { if (hit >= 3 && hit / n > 0.05) printf "%d文のうち%d文\n%s", n, hit, lines }' <<<"$PROSE"
