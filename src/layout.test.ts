import { describe, expect, it } from 'vitest';
import { paginate, parseParagraphNumbers } from './layout';
import type { Footnote, LayoutInput, Paragraph } from './layout';
import { parseFootnotes, parseParagraphs } from './parse';
import { SAMPLE_FOOTNOTES, SAMPLE_OLD_STARTS, SAMPLE_PAGE_LINES, SAMPLE_PARAGRAPHS } from './sample';
import {
  DUP_FOOTNOTES,
  DUP_OLD_STARTS,
  DUP_PAGE_LINES,
  DUP_PARAGRAPHS,
} from './dup-sample';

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

/**
 * 穷举所有合法切分，验证 dp 的最少页数与旧页首保留数确为最优。
 * 保留数按【不同段号】统计：同一旧段号在多页页首出现只计一次。
 */
function bruteForce(
  input: LayoutInput,
  unplaceable: boolean[],
): { pages: number; retained: number } {
  const n = input.paragraphs.length;
  const notes = new Map(input.footnotes.map((f) => [f.id.trim(), f]));
  const lineCount = (lines: string[]) => lines.filter((l) => l.trim()).length;
  const anyUnplaceable = unplaceable.some(Boolean);
  const legacy = new Set(anyUnplaceable ? [] : input.oldPageStarts.map((s) => s.trim()));
  let best: { pages: number; retained: number } | null = null;

  const visit = (start: number, pages: number, matched: Set<string>) => {
    if (start === n) {
      const retained = matched.size;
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
      visit(start + 1, pages + 1, matched);
      return;
    }
    let body = 0;
    const seen = new Set<string>();
    let foot = 0;
    const startNumber = input.paragraphs[start].number.trim();
    const startMatchesLegacy = legacy.has(startNumber);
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
      const nextMatched = startMatchesLegacy ? new Set(matched).add(startNumber) : matched;
      visit(end + 1, pages + 1, nextMatched);
    }
  };
  visit(0, 0, new Set());
  return best!;
}

/** 确定性随机数，供重号对拍使用 */
function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function dupSampleInput(footnotesText: string = DUP_FOOTNOTES): LayoutInput {
  return {
    paragraphs: parseParagraphs(DUP_PARAGRAPHS),
    footnotes: parseFootnotes(footnotesText),
    linesPerPage: DUP_PAGE_LINES,
    oldPageStarts: parseParagraphNumbers(DUP_OLD_STARTS),
  };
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

describe('重号段落：保留数按不同段号优化', () => {
  it('两页会从同一旧段号起头时，改选能保住另一个旧页首的同页数排法', () => {
    // 回归用例：段号 3 出现两次（位置 3、6），旧页首 3、7。
    // 旧的按页命中 DP 会选 5+9 | 3+5+7 | 3（两页起于 §3，§7 被吞），
    // 按不同段号优化后应为 5+9 | 3+5 | 7+3：同样 3 页，保住 {3,7}。
    const input: LayoutInput = {
      paragraphs: [
        para('5', 1),
        para('9', 3),
        para('3', 3),
        para('5', 1),
        para('7', 2),
        para('3', 1),
      ],
      footnotes: [],
      linesPerPage: 6,
      oldPageStarts: ['3', '7'],
    };
    const result = paginate(input);
    expect(result.totalPages).toBe(3);
    expect(result.legacyTotal).toBe(2);
    expect(result.legacyRetained).toBe(2);
    expect(result.pages.map((p) => p.startsWithParagraph)).toEqual(['5', '3', '7']);
    expect(result.pages.map((p) => p.body.map((b) => b.number).join('+'))).toEqual([
      '5+9',
      '3+5',
      '7+3',
    ]);
    expect(result.legacyRetainedNumbers).toEqual(['3', '7']);
    expect(result.repeatedLegacyStarts).toEqual([]);
    // 第二个 §3 没有被顶成页首，而是与 §7 同页
    expect(result.pages[2].body.map((b) => b.number)).toEqual(['7', '3']);
    // 每页都不超上限、段落顺序不丢
    for (const page of result.pages) expect(page.totalLines).toBeLessThanOrEqual(6);
  });

  it('重号讲义样例：初始 4 页保住 2 个不同旧页首，而不是两页同起 §3 只计 1', () => {
    const result = paginate(dupSampleInput());
    expect(result.totalPages).toBe(4);
    expect(result.legacyApplied).toBe(true);
    expect(result.legacyRetained).toBe(2);
    expect(result.legacyTotal).toBe(2);
    expect(result.pages.map((p) => p.startsWithParagraph)).toEqual(['5', '3', '5', '7']);
    expect(result.pages.map((p) => p.body.map((b) => b.number).join('+'))).toEqual([
      '5+9',
      '3',
      '5',
      '7+3',
    ]);
    expect(result.legacyRetainedNumbers).toEqual(['3', '7']);
    expect(result.repeatedLegacyStarts).toEqual([]);
    // 第 4 页正文 5 行 + d2(2) + d3(1) = 8 行
    expect(result.pages[3].bodyLines).toBe(5);
    expect(result.pages[3].footnoteIds).toEqual(['d2', 'd3']);
    expect(result.pages[3].footnoteLines).toBe(3);
    expect(result.pages[3].totalLines).toBe(8);
    // 重号提示存在，但样例本身解析无其他警告
    expect(result.warnings.join('\n')).toContain('段号「3」在正文中出现 2 次');
  });

  it('改注增加尾注行数后按新行数重新选分页，保留数与同号重起提示更新', () => {
    const edited = DUP_FOOTNOTES.replace(
      /d3 \| .*/u,
      'd3 | 尾注一。/ 尾注二。/ 尾注三。/ 尾注四。',
    );
    const result = paginate(dupSampleInput(edited));
    expect(result.totalPages).toBe(5);
    expect(result.legacyRetained).toBe(2);
    expect(result.pages.map((p) => p.startsWithParagraph)).toEqual(['5', '3', '5', '7', '3']);
    // 第二个 §3 这次被顶成第 5 页页首：同号重起，但不同段号仍只计一次
    expect(result.repeatedLegacyStarts).toEqual(['3']);
    expect(result.legacyRetainedNumbers).toEqual(['3', '7']);
    // 第 5 页：第二个 §3 正文 3 行 + d3 4 行 = 7
    expect(result.pages[4].body.map((b) => b.number)).toEqual(['3']);
    expect(result.pages[4].totalLines).toBe(7);
    // 第 3 页第二个 §5 带 d1(2)+d3(4)：正文 3 + 注 6 = 9，仍可排入
    expect(result.pages[2].totalLines).toBe(9);
  });

  it('改注使重号段连同脚注超限：标红该段并整体撤下旧校样', () => {
    const overflowNotes = DUP_FOOTNOTES.replace(
      /d3 \| .*/u,
      `d3 | ${Array.from({ length: 6 }, (_, i) => `六行注${i + 1}`).join(' / ')}`,
    );
    const result = paginate(dupSampleInput(overflowNotes));
    expect(result.legacyApplied).toBe(false);
    expect(result.legacyRetained).toBe(0);
    expect(result.legacyWithdrawnReason).toContain('第 5 段');
    expect(result.overflowParagraphNumbers).toEqual(['5']);
    const overflowPage = result.pages.find((p) => p.overflows);
    expect(overflowPage).toBeDefined();
    expect(overflowPage?.body[0].paragraphId).toBe('p-4'); // 第二个 §5（引用 d1+d3）
    expect(overflowPage?.body[0].overflow).toBe(true);
    expect(overflowPage?.totalLines).toBe(11); // 正文 3 + d1 2 + d3 6
    expect(overflowPage?.keepsLegacyStart).toBe(false);
    // 其余段落仍整段顺排，顺序完整
    expect(result.pages.flatMap((p) => p.body.map((b) => b.paragraphId))).toEqual([
      'p-1',
      'p-2',
      'p-3',
      'p-4',
      'p-5',
      'p-6',
    ]);
  });

  it('随机重号/脚注输入与穷举不同段号最优一致（300 组）', () => {
    const rand = seededRandom(20261201);
    for (let t = 0; t < 300; t++) {
      const n = 1 + Math.floor(rand() * 11);
      const pool = ['1', '2', '3', '5', '5', '7', '9'];
      const labels = Array.from({ length: n }, () => pool[Math.floor(rand() * pool.length)]);
      const noteIds = ['a', 'b', 'c'];
      const footnotes: Footnote[] = noteIds.map((id) => ({
        id,
        lines: Array.from({ length: 1 + Math.floor(rand() * 3) }, (_, i) => `${id}-${i}`),
      }));
      const paragraphs: Paragraph[] = labels.map((number, i) => ({
        id: `p-${t}-${i}`,
        number,
        lines: Array.from({ length: 1 + Math.floor(rand() * 4) }, (_, k) => `行${k}`),
        footnoteRefs: rand() < 0.4 ? noteIds.filter(() => rand() < 0.5) : [],
      }));
      const input: LayoutInput = {
        paragraphs,
        footnotes,
        linesPerPage: 2 + Math.floor(rand() * 7),
        oldPageStarts: ['1', '2', '3', '5', '7', '9'].filter(() => rand() < 0.5),
      };
      const result = paginate(input);
      const expected = bruteForce(input, unplaceableFlags(input));
      expect({ pages: result.totalPages, retained: result.legacyRetained }, `trial ${t}`).toEqual(
        expected,
      );
      // 顺序与容量不变量
      expect(result.pages.flatMap((p) => p.body.map((b) => b.paragraphId))).toEqual(
        paragraphs.map((p) => p.id),
      );
      for (const page of result.pages) {
        if (!page.overflows) expect(page.totalLines).toBeLessThanOrEqual(input.linesPerPage);
      }
    }
  });

  it('数百段只有少量重号时仍快速完成，且计数与页首集合一致', () => {
    const n = 600;
    const paragraphs: Paragraph[] = Array.from({ length: n }, (_, i) => para(String(i + 1), 3));
    // 制造两个重号旧段号：§50 在第 50、100 段各出现一次；§200 在第 200、260 段
    paragraphs[99] = { ...paragraphs[99], number: '50' };
    paragraphs[259] = { ...paragraphs[259], number: '200' };
    const input: LayoutInput = {
      paragraphs,
      footnotes: [],
      linesPerPage: 33,
      oldPageStarts: ['1', '50', '200', '400', '600'],
    };
    const started = performance.now();
    const result = paginate(input);
    const elapsed = performance.now() - started;
    expect(elapsed).toBeLessThan(3000);
    expect(result.totalPages).toBe(55); // 每页最多 11 个 3 行段：ceil(600/11)
    for (const page of result.pages) expect(page.totalLines).toBeLessThanOrEqual(33);
    expect(result.pages.flatMap((p) => p.body)).toHaveLength(600);
    const oldSet = new Set(input.oldPageStarts);
    const distinctStarts = new Set(
      result.pages.map((p) => p.startsWithParagraph).filter((s) => oldSet.has(s)),
    );
    expect(result.legacyRetained).toBe(distinctStarts.size);
    expect(result.warnings.join('\n')).toContain('段号「50」在正文中出现 2 次');
    expect(result.warnings.join('\n')).toContain('段号「200」在正文中出现 2 次');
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
