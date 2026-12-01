/**
 * 校样分页核心（纯函数，无 DOM 依赖）。
 *
 * 规则：
 * 1. 正文段落按原顺序整段排入页面，不拆段。
 * 2. 页面底部列出「本页正文引用到的脚注」，同一页内同一条脚注只排一次。
 * 3. 首要目标：总页数最少；次要目标：尽量让新页首段号命中旧稿页首段号。
 * 4. 某段连同其脚注单独也放不下一页时，该段单独成页并标记超限，
 *    同时旧校样整体撤下（不再按旧稿页首优化）。
 */

export interface Paragraph {
  id: string;
  /** 段号，例如 "1"；旧稿页首段号按此匹配 */
  number: string;
  /** 已断好的正文行，一行一个元素；空白行不计行数 */
  lines: string[];
  /** 本段引用的脚注 id */
  footnoteRefs: string[];
}

export interface Footnote {
  id: string;
  /** 逐行脚注文字，一行一个元素；空白行不计行数 */
  lines: string[];
}

export interface LayoutInput {
  paragraphs: Paragraph[];
  footnotes: Footnote[];
  /** 每页行数上限（正文行 + 脚注行） */
  linesPerPage: number;
  /** 旧稿每页页首段号 */
  oldPageStarts: string[];
}

export interface BodyBlock {
  paragraphId: string;
  number: string;
  lines: string[];
  footnoteRefs: string[];
  /** 该段单独连同脚注也超过行数上限 */
  overflow: boolean;
}

export interface Page {
  /** 1 起 */
  number: number;
  startsWithParagraph: string;
  body: BodyBlock[];
  bodyLines: number;
  /** 本页脚注 id，按首次被引用的顺序，同一页只出现一次 */
  footnoteIds: string[];
  /** 本页被两段及以上共同引用的脚注 */
  sharedFootnoteIds: string[];
  footnoteLines: number;
  totalLines: number;
  /** 本页页首段号命中旧稿页首 */
  keepsLegacyStart: boolean;
  /** 本页正文连同脚注超过上限 */
  overflows: boolean;
}

export interface LayoutResult {
  pages: Page[];
  totalPages: number;
  /** 旧校样是否仍然有效并参与优化 */
  legacyApplied: boolean;
  legacyWithdrawnReason: string | null;
  /** 命中的旧页首段号数量 */
  legacyRetained: number;
  /** 旧稿页首段号数量（去重后） */
  legacyTotal: number;
  /** 单独也放不下的段号 */
  overflowParagraphNumbers: string[];
  warnings: string[];
}

export function countLines(lines: string[]): number {
  return lines.filter((line) => line.trim().length > 0).length;
}

export function normalizeLines(lines: string[]): string[] {
  return lines
    .map((line) => line.replace(/\s+$/u, ''))
    .filter((line) => line.trim().length > 0);
}

function uniqueIds(ids: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

interface DpNode {
  pages: number;
  retained: number;
  end: number;
}

/**
 * 动态规划：dp[i] = 从第 i 段排到末尾所需的最少页数，
 * 页数相同则取命中旧页首最多的方案。页首命中只依赖当前页起点，
 * 可以安全地按页累加。
 */
export function paginate(input: LayoutInput): LayoutResult {
  const warnings: string[] = [];
  const linesPerPage = Math.max(1, Math.floor(Number(input.linesPerPage) || 0));

  const paragraphs = input.paragraphs;
  const footnotesById = new Map<string, Footnote>();
  for (const fn of input.footnotes) {
    const id = fn.id.trim();
    if (!id) {
      warnings.push('有一条脚注没有编号，已跳过。');
      continue;
    }
    if (footnotesById.has(id)) {
      warnings.push(`脚注编号「${id}」重复，只采用第一次出现的一条。`);
      continue;
    }
    footnotesById.set(id, { ...fn, id, lines: normalizeLines(fn.lines) });
  }

  const paraNums = new Set<string>();
  for (const p of paragraphs) {
    if (paraNums.has(p.number.trim())) {
      warnings.push(`段号「${p.number.trim()}」重复，旧页首命中按页统计。`);
    }
    paraNums.add(p.number.trim());
  }

  const referenced = new Set<string>();
  const missingRefs = new Set<string>();
  for (const p of paragraphs) {
    for (const ref of p.footnoteRefs) {
      const id = ref.trim();
      if (!id) continue;
      if (!footnotesById.has(id)) missingRefs.add(id);
      else referenced.add(id);
    }
  }
  if (missingRefs.size > 0) {
    warnings.push(`正文引用了不存在的脚注：${[...missingRefs].join('、')}（按 0 行计）。`);
  }
  for (const id of footnotesById.keys()) {
    if (!referenced.has(id)) warnings.push(`脚注「${id}」未被任何段落引用，不会出现在校样中。`);
  }

  const bodyLineCount = paragraphs.map((p) => countLines(p.lines));
  const fnLineCount = (id: string) => countLines(footnotesById.get(id)?.lines ?? []);

  const refsOf = (p: Paragraph) =>
    uniqueIds(p.footnoteRefs).filter((id) => footnotesById.has(id));

  /** 一段单独连同自己的脚注也放不下 → 永远无法整段排入任何一页 */
  const unplaceable = paragraphs.map((p, index) => {
    const fnLines = refsOf(p).reduce((sum, id) => sum + fnLineCount(id), 0);
    return bodyLineCount[index] + fnLines > linesPerPage;
  });
  const overflowIndexes = unplaceable
    .map((bad, index) => (bad ? index : -1))
    .filter((index) => index >= 0);
  const overflowParagraphNumbers = overflowIndexes.map((i) => paragraphs[i].number.trim());
  const overflow = overflowIndexes.length > 0;
  const legacyWithdrawnReason = overflow
    ? `第 ${overflowParagraphNumbers.join('、')} 段连同脚注超过每页 ${linesPerPage} 行，无法整段排入，旧校样已撤下。`
    : null;

  const oldStarts = new Set(
    input.oldPageStarts.map((s) => s.trim()).filter((s) => s.length > 0),
  );
  const missingOldStarts = [...oldStarts].filter((s) => !paraNums.has(s));
  if (missingOldStarts.length > 0) {
    warnings.push(`旧稿页首段号在正文中找不到：${missingOldStarts.join('、')}（不计入保留数）。`);
  }
  const legacyTotal = [...oldStarts].filter((s) => paraNums.has(s)).length;
  const legacyApplied = legacyTotal > 0 && !overflow;

  const n = paragraphs.length;
  const dp: DpNode[] = new Array(n + 1);
  dp[n] = { pages: 0, retained: 0, end: n - 1 };

  const startMatch = (index: number) =>
    legacyApplied && oldStarts.has(paragraphs[index].number.trim()) ? 1 : 0;

  for (let i = n - 1; i >= 0; i--) {
    const candidates: DpNode[] = [];

    if (unplaceable[i]) {
      // 该段无法与任何段同页，强制单独成页；旧校样已撤下，不计旧页首。
      candidates.push({
        pages: 1 + dp[i + 1].pages,
        retained: dp[i + 1].retained,
        end: i,
      });
    } else {
      let bodyLines = 0;
      let footnoteLines = 0;
      const seen = new Set<string>();
      for (let j = i; j < n; j++) {
        if (unplaceable[j]) break; // 无法塞进含其他段的页
        bodyLines += bodyLineCount[j];
        for (const id of refsOf(paragraphs[j])) {
          if (!seen.has(id)) {
            seen.add(id);
            footnoteLines += fnLineCount(id);
          }
        }
        const total = bodyLines + footnoteLines;
        if (total > linesPerPage) break; // 行数随 j 单调不减，可直接停
        candidates.push({
          pages: 1 + dp[j + 1].pages,
          retained: startMatch(i) + dp[j + 1].retained,
          end: j,
        });
      }
    }

    let best = candidates[0];
    for (const candidate of candidates) {
      if (
        candidate.pages < best.pages ||
        (candidate.pages === best.pages && candidate.retained > best.retained) ||
        (candidate.pages === best.pages &&
          candidate.retained === best.retained &&
          candidate.end > best.end)
      ) {
        best = candidate;
      }
    }
    dp[i] = best;
  }

  const pages: Page[] = [];
  let matchedLegacy = new Set<string>();
  let pageNumber = 1;
  for (let i = 0; i < n; i = dp[i].end + 1) {
    const end = dp[i].end;
    const blockIndexes: number[] = [];
    for (let k = i; k <= end; k++) blockIndexes.push(k);
    const blockParas = blockIndexes.map((k) => paragraphs[k]);
    const footnoteIds: string[] = [];
    const refTally = new Map<string, number>();
    for (const p of blockParas) {
      for (const id of refsOf(p)) {
        refTally.set(id, (refTally.get(id) ?? 0) + 1);
        if (!footnoteIds.includes(id)) footnoteIds.push(id);
      }
    }
    const sharedFootnoteIds = footnoteIds.filter((id) => (refTally.get(id) ?? 0) >= 2);
    const bodyLines = blockParas.reduce((sum, p) => sum + countLines(p.lines), 0);
    const footnoteLines = footnoteIds.reduce((sum, id) => sum + fnLineCount(id), 0);
    const startsWithParagraph = blockParas[0].number.trim();
    const keepsLegacyStart =
      legacyApplied && oldStarts.has(startsWithParagraph);
    if (keepsLegacyStart) matchedLegacy.add(startsWithParagraph);

    pages.push({
      number: pageNumber,
      startsWithParagraph,
      body: blockParas.map((p, offset) => ({
        paragraphId: p.id,
        number: p.number.trim(),
        lines: normalizeLines(p.lines),
        footnoteRefs: refsOf(p),
        overflow: unplaceable[blockIndexes[offset]],
      })),
      bodyLines,
      footnoteIds,
      sharedFootnoteIds,
      footnoteLines,
      totalLines: bodyLines + footnoteLines,
      keepsLegacyStart,
      overflows: unplaceable[i],
    });
    pageNumber++;
  }

  return {
    pages,
    totalPages: pages.length,
    legacyApplied,
    legacyWithdrawnReason,
    legacyRetained: legacyApplied ? matchedLegacy.size : 0,
    legacyTotal,
    overflowParagraphNumbers,
    warnings,
  };
}

/** 把输入文本按逗号、空格或换行拆成段号列表 */
export function parseParagraphNumbers(text: string): string[] {
  return uniqueIds(text.split(/[\s,，、;；]+/u));
}
