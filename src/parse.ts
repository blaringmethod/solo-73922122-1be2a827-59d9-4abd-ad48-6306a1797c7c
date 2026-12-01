import type { Footnote, Paragraph } from './layout';

/** 解析正文块：`## 段号 | 引用的脚注（逗号分隔）`，其后每行一个排版行。 */
export function parseParagraphs(text: string): Paragraph[] {
  const paragraphs: Paragraph[] = [];
  let current: Paragraph | null = null;
  for (const rawLine of text.split(/\r?\n/u)) {
    const header = rawLine.match(/^\s*##\s*([^|]+?)\s*(?:\|\s*(.*))?\s*$/u);
    if (header) {
      const number = header[1].trim();
      current = {
        id: `p-${paragraphs.length + 1}`,
        number,
        lines: [],
        footnoteRefs: (header[2] ?? '')
          .split(/[,，、\s]+/u)
          .map((s) => s.trim())
          .filter(Boolean),
      };
      paragraphs.push(current);
      continue;
    }
    if (current) current.lines.push(rawLine);
  }
  return paragraphs;
}

export function formatParagraphs(paragraphs: Paragraph[]): string {
  return paragraphs
    .map((p) => {
      const refs = p.footnoteRefs.join(',');
      const head = refs ? `## ${p.number} | ${refs}` : `## ${p.number}`;
      return [head, ...p.lines].join('\n');
    })
    .join('\n');
}

/** 解析脚注：每行 `编号 | 文字`，文字用 `/` 分行。 */
export function parseFootnotes(text: string): Footnote[] {
  const footnotes: Footnote[] = [];
  for (const rawLine of text.split(/\r?\n/u)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const at = trimmed.indexOf('|');
    if (at < 0) {
      footnotes.push({ id: trimmed, lines: [] });
      continue;
    }
    const id = trimmed.slice(0, at).trim();
    const lines = trimmed
      .slice(at + 1)
      .split('/')
      .map((s) => s.trim())
      .filter(Boolean);
    footnotes.push({ id, lines });
  }
  return footnotes;
}

export function formatFootnotes(footnotes: Footnote[]): string {
  return footnotes.map((f) => `${f.id} | ${f.lines.join(' / ')}`).join('\n');
}
