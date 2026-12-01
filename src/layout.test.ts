import { describe, expect, it } from 'vitest';
import { paginate, parseParagraphNumbers } from './layout';
import type { Footnote, LayoutInput, Paragraph } from './layout';
import { parseFootnotes, parseParagraphs } from './parse';
import { SAMPLE_FOOTNOTES, SAMPLE_OLD_STARTS, SAMPLE_PAGE_LINES, SAMPLE_PARAGRAPHS } from './sample';

function para(number: string, lineCount: number, refs: string[] = []): Paragraph {
  return {
    id: `p-${number}`,
    number,
    lines: Array.from({ length: lineCount }, (_, i) => `第${number}段第${i + 1}行`),
    footnoteRefs: refs,
  };
}

function note(id: string, lineCount: number): Footnote {
  return {
    id,
    lines: Array.from({ length: lineCount }, (_, i) => `${id} 第${i + 1}行`),
  };
}

const sampleInput = (): LayoutInput => ({
  paragraphs: parseParagraphs(SAMPLE_PARAGRAPHS),
  footnotes: parseFootnotes(SAMPLE_FOOTNOTES),
  linesPerPage: SAMPLE_PAGE_LINES,
  oldPageStarts: parseParagraphNumbers(SAMPLE_OLD_STARTS),
});

/** 穷举所有合法切分，验证 dp 的最少页数与旧页首保留数确为最优 */
function bruteForce(
  input: LayoutInput,
  unplaceable: boolean[],
): { pages: number; retained: number } {
  const n = input.paragraphs.length;
  const notes = new Map(input.footnotes.map((f) => [f.id.trim(), f]));
  const lineCount = (lines: string[]) => lines.filter((l) => l.trim()).length;
  const anyUnplaceable = unplaceable.some(Boolean);
  const legacy = new Set(
    anyUnplaceable ? [] : input.oldPageStarts.map((s) => s.trim()),
  );
  let best: { pages: number; retained: number } | null = null;

  const visit = (start: number, pages: number, retained: number) => {
    if (start === n) {
      if (
        !best ||
        pages < best.pages ||
        (pages === best.pages && retained > best.retained)
      ) {
        best = { pages, retained };
      }
      return;
    }
    if (unplaceable[start]) {
      // 该段单独成页，且不再追求旧页首
      visit(start + 1, pages + 1, retained);
      return;
    }
    let body = 0;
    const seen = new Set<string>();
    let foot = 0;
    for (let end = start; end < n; end++) {
      if (unplaceable[end]) break;
      const p = input.paragraphs[end];
      body += lineCount(p.lines);
      for (const id of p.footnoteRefs) {
        const trimmed = id.trim();
        if (!notes.has(trimmed) || seen.has(trimmed)) continue;
        seen.add(trimmed);
        foot += lineCount(notes.get(trimmed)!.lines);
      }
      if (body + foot > input.linesPerPage) break;
      const pageStart = input.paragraphs[start];
      const keeps = legacy.has(pageStart.number) ? 1 : 0;
      visit(end + 1, pages + 1, retained + keeps);
    }
  };
  visit(0, 0, 0);
  return best!;
}

function unplaceableFlags(input: LayoutInput): boolean[] {
  const notes = new Map(input.footnotes.map((f) => [f.id.trim(), f]));
  const lineCount = (lines: string[]) => lines.filter((l) => l.trim()).length;
  return input.paragraphs.map((p) => {
    const body = lineCount(p.lines);
    const foot = [...new Set(p.footnoteRefs.map((id) => id.trim()))]
      .filter((id) => notes.has(id))
      .reduce((sum, id) => sum + lineCount(notes.get(id)!.lines), 0);
    return body + foot > input.linesPerPage;
  });
}

describe('分页核心', () => {
  it('每页不超行数上限，正文按原顺序整段排入', () => {
    const result = paginate(sampleInput());
    expect(result.totalPages).toBeGreaterThan(0);
    const seen = result.pages.flatMap((p) => p.body.map((b) => b.number));
    expect(seen).toEqual(sampleInput().paragraphs.map((p) => p.number.trim()));
    for (const page of result.pages) {
      expect(page.totalLines).toBeLessThanOrEqual(SAMPLE_PAGE_LINES);
    }
  });

  it('总页数与旧页首保留数为穷举最优', () => {
    for (const linesPerPage of [6, 7, 8, 9, 10, 12]) {
      const input = { ...sampleInput(), linesPerPage };
      const result = paginate(input);
      const expected = bruteForce(input, unplaceableFlags(input));
      expect({ pages: result.totalPages, retained: result.legacyRetained }).toEqual(expected);
    }
  });

  it('同一页两段共用一条脚注时只排一次，也只计一次行数', () => {
    const input: LayoutInput = {
      paragraphs: [para('1', 2, ['n1']), para('2', 3, ['n1']), para('3', 2, ['n2'])],
      footnotes: [note('n1', 2), note('n2', 1)],
      linesPerPage: 8,
      oldPageStarts: [],
    };
    const result = paginate(input);
    const first = result.pages[0];
    expect(first.body.map((b) => b.number)).toEqual(['1', '2']);
    expect(first.footnoteIds).toEqual(['n1']);
    expect(first.footnoteLines).toBe(2);
    expect(first.sharedFootnoteIds).toEqual(['n1']);
    // 正文 5 + 脚注 2 = 7 行，而不是按引用次数算成 9 行
    expect(first.totalLines).toBe(7);
    expect(first.overflows).toBe(false);
    // n1 全稿只在本页出现一次
    const occurrences = result.pages.filter((p) => p.footnoteIds.includes('n1')).length;
    expect(occurrences).toBe(1);
  });

  it('共用脚注每页各自只排一次，跨页不重复计行', () => {
    const input: LayoutInput = {
      paragraphs: [para('1', 2, ['n1']), para('2', 2, ['n1']), para('3', 1, ['n1'])],
      footnotes: [note('n1', 3)],
      linesPerPage: 6,
      oldPageStarts: [],
    };
    const result = paginate(input);
    expect(result.totalPages).toBe(2);
    // 1+2 需 4+3=7 行，加脚注 3 行共 10 行，超过 6 行上限，只能 1 与 2+3 分开
    expect(result.pages.map((p) => p.body.map((b) => b.number).join('+'))).toEqual([
      '1',
      '2+3',
    ]);
    for (const page of result.pages) {
      expect(page.footnoteIds).toEqual(['n1']);
      expect(page.footnoteLines).toBe(3);
      expect(page.totalLines).toBeLessThanOrEqual(6);
      expect(page.sharedFootnoteIds).toEqual(page.body.length >= 2 ? ['n1'] : []);
    }
  });

  it('改一条脚注增加行数后按新行数重排，页数可增加', () => {
    const base: LayoutInput = {
      paragraphs: [para('1', 3, ['n1']), para('2', 3, []), para('3', 3, []), para('4', 3, [])],
      footnotes: [note('n1', 1)],
      linesPerPage: 7,
      oldPageStarts: ['1', '3'],
    };
    const before = paginate(base);
    expect(before.totalPages).toBe(2);
    expect(before.pages.map((p) => p.body.map((b) => b.number).join('+'))).toEqual([
      '1+2',
      '3+4',
    ]);

    const after = paginate({
      ...base,
      footnotes: [note('n1', 3)],
    });
    expect(after.totalPages).toBe(3);
    expect(after.pages[0].footnoteLines).toBe(3);
    expect(after.pages[0].body.map((b) => b.number)).toEqual(['1']);
    expect(after.pages[0].totalLines).toBeLessThanOrEqual(7);
    // 页数从 2 增到 3，第 2 页起头由 3 变成 2；旧页首 1、3 仍落在页首
    expect(after.pages.map((p) => p.startsWithParagraph)).toEqual(['1', '2', '3']);
    expect(after.legacyRetained).toBe(2);
  });

  it('优先总页数最少，其次才保旧页首', () => {
    // 保住旧页首 3 需要多一页；按优先级应选 3 页、只保住 1
    const input: LayoutInput = {
      paragraphs: [para('1', 6, []), para('2', 2, []), para('3', 4, []), para('4', 6, [])],
      footnotes: [],
      linesPerPage: 6,
      oldPageStarts: ['1', '3'],
    };
    const result = paginate(input);
    expect(result.totalPages).toBe(3);
    expect(result.pages.map((p) => p.startsWithParagraph)).toEqual(['1', '2', '4']);
    expect(result.legacyRetained).toBe(1);

    // 页数仍是 3，但放宽上限后第 2 页从旧页首 3 起头，命中数由 1 升到 2
    const relaxed = paginate({ ...input, linesPerPage: 8 });
    expect(relaxed.totalPages).toBe(3);
    expect(relaxed.pages.map((p) => p.startsWithParagraph)).toEqual(['1', '3', '4']);
    expect(relaxed.legacyRetained).toBe(2);
  });

  it('一段连同脚注装不下一页时单独成页、标红并撤下旧校样', () => {
    const input: LayoutInput = {
      paragraphs: [
        para('1', 2, []),
        para('2', 3, ['n1']),
        para('3', 2, []),
      ],
      footnotes: [note('n1', 4)],
      linesPerPage: 5,
      oldPageStarts: ['1', '2', '3'],
    };
    const result = paginate(input);
    expect(result.overflowParagraphNumbers).toEqual(['2']);
    expect(result.legacyApplied).toBe(false);
    expect(result.legacyRetained).toBe(0);
    expect(result.legacyWithdrawnReason).toContain('第 2 段');
    const overflowPage = result.pages.find((p) => p.overflows)!;
    expect(overflowPage.body.map((b) => b.number)).toEqual(['2']);
    expect(overflowPage.body[0].overflow).toBe(true);
    expect(overflowPage.totalLines).toBe(7);
    expect(overflowPage.keepsLegacyStart).toBe(false);
    // 其他段仍能正常排页，且没有段被拆到两页
    expect(result.pages.map((p) => p.body.map((b) => b.number).join('+'))).toEqual([
      '1',
      '2',
      '3',
    ]);
    expect(result.warnings).toEqual([]);
  });

  it('同一页只有一段时不算共用脚注', () => {
    const input: LayoutInput = {
      paragraphs: [para('1', 2, ['n1']), para('2', 3, []), para('3', 2, [])],
      footnotes: [note('n1', 1)],
      linesPerPage: 5,
      oldPageStarts: [],
    };
    const result = paginate(input);
    expect(result.pages[0].sharedFootnoteIds).toEqual([]);
    expect(result.pages[0].footnoteIds).toEqual(['n1']);
  });

  it('撤下旧校样后只按最少页数排，不再追求页首命中', () => {
    const input: LayoutInput = {
      paragraphs: [para('1', 3, []), para('2', 3, []), para('3', 3, []), para('4', 3, [])],
      footnotes: [],
      linesPerPage: 6,
      oldPageStarts: ['1', '3'],
    };
    const result = paginate(input);
    expect(result.legacyApplied).toBe(true);
    expect(result.pages.map((p) => p.startsWithParagraph)).toEqual(['1', '3']);

    // 正文中不存在的旧页首不计入分数，并给出警告
    const partial = paginate({ ...input, oldPageStarts: ['1', '99'] });
    expect(partial.legacyTotal).toBe(1);
    expect(partial.warnings.join()).toContain('99');
  });

  it('空行不计行数，行尾空白被清掉', () => {
    const input: LayoutInput = {
      paragraphs: [
        {
          id: 'p-1',
          number: '1',
          lines: ['第一行   ', '', '  ', '第二行'],
          footnoteRefs: ['n1'],
        },
      ],
      footnotes: [{ id: 'n1', lines: ['注一', '', '注二  '] }],
      linesPerPage: 4,
      oldPageStarts: [],
    };
    const result = paginate(input);
    expect(result.pages[0].bodyLines).toBe(2);
    expect(result.pages[0].footnoteLines).toBe(2);
    expect(result.pages[0].body[0].lines).toEqual(['第一行', '第二行']);
  });

  it('缺号脚注、重复脚注、未引用脚注给出警告但不崩溃', () => {
    const input: LayoutInput = {
      paragraphs: [para('1', 2, ['ghost', 'n1']), para('2', 2, ['n1'])],
      footnotes: [note('n1', 1), note('n1', 1), note('unused', 1)],
      linesPerPage: 6,
      oldPageStarts: [],
    };
    const result = paginate(input);
    const text = result.warnings.join('\n');
    expect(text).toContain('ghost');
    expect(text).toContain('unused');
    expect(text).toContain('重复');
    expect(result.totalPages).toBe(1);
    expect(result.pages[0].footnoteIds).toEqual(['n1']);
  });
});

describe('文本录入', () => {
  it('正文与脚注可往返解析', () => {
    const paragraphs = parseParagraphs(SAMPLE_PARAGRAPHS);
    expect(paragraphs).toHaveLength(13);
    expect(paragraphs[0].number).toBe('1');
    expect(paragraphs[0].footnoteRefs).toEqual(['n1']);
    expect(paragraphs[2].footnoteRefs).toEqual([]);
    expect(paragraphs[1].footnoteRefs).toEqual(['n1', 'n2']);
    expect(paragraphs[7].lines).toHaveLength(4);

    const notes = parseFootnotes(SAMPLE_FOOTNOTES);
    expect(notes).toHaveLength(7);
    expect(notes[0].lines).toHaveLength(2);
  });

  it('旧页首段号按逗号、空格、换行拆分', () => {
    expect(parseParagraphNumbers('1, 3、5；7\n9 11')).toEqual(['1', '3', '5', '7', '9', '11']);
    expect(parseParagraphNumbers('1,1,2')).toEqual(['1', '2']);
  });
});
