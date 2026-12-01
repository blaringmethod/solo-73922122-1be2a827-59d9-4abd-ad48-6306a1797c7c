/**
 * 校样分页核心（纯函数，无 DOM 依赖）。
 *
 * 规则：
 * 1. 正文段落按原顺序整段排入页面，不拆段。
 * 2. 页面底部列出「本页正文引用到的脚注」，同一页内同一条脚注只排一次。
 * 3. 首要目标：总页数最少；次要目标：尽量让【不同的】旧稿页首段号成为新页首。
 *    同一段号在正文里出现多次时，即使有两页都从该号起头，保留数也只计一次
 *    （按不同段号计数），因此分页会优先把容量让给尚未保住的其他旧页首。
 * 4. 若某段连同其脚注单独也放不下一页时，该段单独成页并标记超限，
 *    同时旧校样整体撤下（不再按旧稿页首优化）。
 *
 * 重号的状态化：只有「属于旧稿页首集合、且在正文出现至少两次」的段号需要
 * 位图去重（这类重号在数百段讲义里通常只有一两个）；只出现一次的旧段号
 * 奖励天然不可重复，仍按普通倒序 DP 累加。
 */

export interface Paragraph {
  id: string;
  /** 段号，例如 "1"；旧稿页首段号按此匹配。同号段落允许出现多次 */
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
  /** 旧稿每页页首段号（可有重复录入，内部按不同段号去重） */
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
  /** 本页页首段号命中旧稿页首（按段号字符串匹配；重号时多页可同时为 true） */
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
  /** 命中的【不同】旧稿页首段号数量（重号不重复计） */
  legacyRetained: number;
  /** 旧稿页首段号数量（去重后、且能在正文中找到） */
  legacyTotal: number;
  /** 实际成为页首的不同旧稿段号，按首次成为页首的顺序 */
  legacyRetainedNumbers: string[];
  /** 所选排法中作为两页及以上页首出现的旧稿段号（同号重起，仅提示用） */
  repeatedLegacyStarts: string[];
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

/** 位图 DP 允许的最大重号位数；超过则退回按页命中的普通 DP（极端输入兜底） */
const MASK_DP_MAX_BITS = 12;
/** 位图 DP 状态数上限，避免超大输入分配过多内存 */
const MASK_DP_MAX_STATES = 2_000_000;

/**
 * 动态规划：dp[i] = 从第 i 段排到末尾所需的最少页数，
 * 页数相同则取命中【不同旧页首段号】最多的方案，再相同则优先把当前页排满。
 *
 * 旧校样撤下（有段超限）或没有有效旧页首时，奖励恒为 0，走普通倒序 DP。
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

  // 每个段号在正文中出现的次数（同号段落由此识别）
  const numberOccurrences = new Map<string, number>();
  for (const p of paragraphs) {
    const num = p.number.trim();
    numberOccurrences.set(num, (numberOccurrences.get(num) ?? 0) + 1);
  }
  const paraNums = new Set(numberOccurrences.keys());
  for (const [num, count] of numberOccurrences) {
    if (count > 1) {
      warnings.push(
        `段号「${num}」在正文中出现 ${count} 次（同号段落）；旧稿页首按不同段号计数，` +
          '同一旧段号即使有多页以此起头也只保留一个，分页会优先补回其余旧页首。',
      );
    }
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

  // 规划切分：bounds[i] = 第 i 页覆盖的段落下标区间 [start, end]
  const bounds: Array<[number, number]> = [];

  if (!legacyApplied) {
    // 旧校样不参与优化：奖励恒为 0，普通倒序 DP，平局优先排满当前页。
    const dp: DpNode[] = new Array(n + 1);
    dp[n] = { pages: 0, retained: 0, end: n - 1 };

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
            retained: dp[j + 1].retained,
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

    for (let i = 0; i < n; i = dp[i].end + 1) {
      bounds.push([i, dp[i].end]);
    }
  } else {
    // 旧校样有效：次要目标按【不同段号】计。
    // 只有“旧页首且正文重号”的段号需要位图记录是否已经计过；
    // 其余旧段号在正文只出现一次，命中即 +1，不会重复。
    const dupMaskByNumber = new Map<string, number>();
    const dupNumbers: string[] = [];
    for (const s of oldStarts) {
      if ((numberOccurrences.get(s) ?? 0) >= 2) {
        dupMaskByNumber.set(s, 1 << dupNumbers.length);
        dupNumbers.push(s);
      }
    }
    const dupBits = dupNumbers.length;
    const maskCount = 1 << dupBits;
    const useMaskDp = dupBits <= MASK_DP_MAX_BITS && (n + 1) * maskCount <= MASK_DP_MAX_STATES;

    if (!useMaskDp) {
      // 极端重号输入的兜底：退回按页命中的普通 DP（界面计数仍按不同段号去重）。
      warnings.push(
        `重号旧页首段号多达 ${dupBits} 个，超出位图优化范围，分页按页首命中数择优；保留数仍按不同段号统计。`,
      );
      const dp: DpNode[] = new Array(n + 1);
      dp[n] = { pages: 0, retained: 0, end: n - 1 };
      const startMatch = (index: number) =>
        oldStarts.has(paragraphs[index].number.trim()) ? 1 : 0;

      for (let i = n - 1; i >= 0; i--) {
        const candidates: DpNode[] = [];
        let bodyLines = 0;
        let footnoteLines = 0;
        const seen = new Set<string>();
        for (let j = i; j < n; j++) {
          bodyLines += bodyLineCount[j];
          for (const id of refsOf(paragraphs[j])) {
            if (!seen.has(id)) {
              seen.add(id);
              footnoteLines += fnLineCount(id);
            }
          }
          if (bodyLines + footnoteLines > linesPerPage) break;
          candidates.push({
            pages: 1 + dp[j + 1].pages,
            retained: startMatch(i) + dp[j + 1].retained,
            end: j,
          });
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
      for (let i = 0; i < n; i = dp[i].end + 1) {
        bounds.push([i, dp[i].end]);
      }
    } else {
      const uniqueOldStarts = new Set<string>();
      for (const s of oldStarts) {
        if (!dupMaskByNumber.has(s)) uniqueOldStarts.add(s);
      }

      // reach[i] = 从第 i 段起，一页最多能容纳到的段下标（行数单调，可行端连续）
      const reach = new Int32Array(n);
      for (let i = 0; i < n; i++) {
        let bodyLines = 0;
        let footnoteLines = 0;
        const seen = new Set<string>();
        let last = i - 1;
        for (let j = i; j < n; j++) {
          bodyLines += bodyLineCount[j];
          for (const id of refsOf(paragraphs[j])) {
            if (!seen.has(id)) {
              seen.add(id);
              footnoteLines += fnLineCount(id);
            }
          }
          if (bodyLines + footnoteLines > linesPerPage) break;
          last = j;
        }
        reach[i] = last; // legacyApplied 时无超限段，last 至少为 i
      }

      const stride = maskCount;
      const totalStates = (n + 1) * stride;
      const dpPages = new Int32Array(totalStates);
      const dpReward = new Int32Array(totalStates);
      const choiceEnd = new Int32Array(totalStates);
      choiceEnd.fill(-1);
      // 基准行 i=n：所有 mask 下都是 0 页、0 奖励。

      for (let i = n - 1; i >= 0; i--) {
        const num = paragraphs[i].number.trim();
        const dupBit = dupMaskByNumber.get(num);
        const isUniqueOld = uniqueOldStarts.has(num);
        const row = i * stride;

        for (let mask = 0; mask < maskCount; mask++) {
          let contribution = 0;
          let nextMask = mask;
          if (dupBit !== undefined) {
            // 该重号旧段号：只有第一次成为页首时计 1，之后同号再作页首计 0
            if ((mask & dupBit) === 0) contribution = 1;
            nextMask = mask | dupBit;
          } else if (isUniqueOld) {
            contribution = 1;
          }

          let bestPages = Number.POSITIVE_INFINITY;
          let bestReward = -1;
          let bestEnd = -1;

          for (let j = i; j <= reach[i]; j++) {
            const pages = 1 + dpPages[(j + 1) * stride + nextMask];
            const reward = contribution + dpReward[(j + 1) * stride + nextMask];
            if (
              pages < bestPages ||
              (pages === bestPages && reward > bestReward) ||
              (pages === bestPages && reward === bestReward && j > bestEnd)
            ) {
              bestPages = pages;
              bestReward = reward;
              bestEnd = j;
            }
          }

          dpPages[row + mask] = bestPages;
          dpReward[row + mask] = bestReward;
          choiceEnd[row + mask] = bestEnd;
        }
      }

      // 从 (0, 0) 重建确定性切分，并沿位图更新已计数的重号
      let mask = 0;
      for (let i = 0; i < n; ) {
        const end = choiceEnd[i * stride + mask];
        bounds.push([i, end]);
        const dupBit = dupMaskByNumber.get(paragraphs[i].number.trim());
        if (dupBit !== undefined) mask |= dupBit;
        i = end + 1;
      }
    }
  }

  const pages: Page[] = [];
  const matchedLegacy = new Set<string>();
  const retainedNumbers: string[] = [];
  const legacyStartCounts = new Map<string, number>();
  let pageNumber = 1;
  for (const [i, end] of bounds) {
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
    const keepsLegacyStart = legacyApplied && oldStarts.has(startsWithParagraph);
    if (keepsLegacyStart) {
      if (!matchedLegacy.has(startsWithParagraph)) {
        matchedLegacy.add(startsWithParagraph);
        retainedNumbers.push(startsWithParagraph);
      }
      legacyStartCounts.set(
        startsWithParagraph,
        (legacyStartCounts.get(startsWithParagraph) ?? 0) + 1,
      );
    }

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

  const repeatedLegacyStarts = retainedNumbers.filter(
    (num) => (legacyStartCounts.get(num) ?? 0) >= 2,
  );

  return {
    pages,
    totalPages: pages.length,
    legacyApplied,
    legacyWithdrawnReason,
    legacyRetained: legacyApplied ? matchedLegacy.size : 0,
    legacyTotal,
    legacyRetainedNumbers: retainedNumbers,
    repeatedLegacyStarts,
    overflowParagraphNumbers,
    warnings,
  };
}

/** 把输入文本按逗号、空格或换行拆成段号列表（去重，保持首次出现顺序） */
export function parseParagraphNumbers(text: string): string[] {
  return uniqueIds(text.split(/[\s,，、;；]+/u));
}
