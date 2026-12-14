const NOT_PROSE = [
  /```[\s\S]*?```/gu,
  /`[^`\n]*`/gu,
  /\[[^\]]*\]\([^)]*\)/gu,
  /[\w.:~@%+=&?#-]*[/\\][\w.:~@%+=&?#/\\-]*/gu,
  /[\w.+-]+@[\w-]+\.[\w.-]+/gu,
  // 引用した語句は書き手の地の文ではない
  /「[^」\n]*」|『[^』\n]*』|"[^"\n]*"|“[^”\n]*”/gu,
];

/**
 * コード、リンク、パス、メールアドレス、引用を空白に置き換え、書き手の地の文だけを残す。
 */
export function proseOf(text: string): string {
  return NOT_PROSE.reduce((rest, pattern) => rest.replace(pattern, ' '), text);
}
