#!/usr/bin/env bash
# 書き直しの前後で、数値・日時と、義務や限定を表す語の数が変わった箇所を出す。
# 使い方: facts.sh <直す前のファイル> <直した後のファイル>
set -eu

BEFORE="${1:?usage: facts.sh <before> <after>}"
AFTER="${2:?usage: facts.sh <before> <after>}"

facts() {
  rg -o --no-filename --no-line-number \
    -e '[0-9０-９][0-9０-９.,:/-]*(%|％|年|月|日|時|分|秒|円|件|人|回|本|倍|個|割)?' \
    -e '必ず|必須|禁止|以上|以下|未満|超|まで|だけ|のみ|すべて|全て|一部|原則|例外|予定|可能性|ない|ません' \
    "$1" | sort | uniq -c | awk '{print $2 "\t" $1}'
}

{
  facts "$BEFORE" | sed 's/^/before\t/'
  facts "$AFTER" | sed 's/^/after\t/'
} | awk -F '\t' '
  { seen[$2] = 1; count[$1, $2] = $3 }
  END {
    for (k in seen)
      if (count["before", k] + 0 != count["after", k] + 0)
        printf "%s: %d → %d\n", k, count["before", k], count["after", k]
  }' | sort
