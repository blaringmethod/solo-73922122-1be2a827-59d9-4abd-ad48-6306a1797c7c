import type { Footnote, LayoutInput, LayoutResult, Paragraph } from './layout';
import { paginate } from './layout';
import { parseFootnotes, parseParagraphs } from './parse';
import {
  SAMPLE_FOOTNOTES,
  SAMPLE_OLD_STARTS,
  SAMPLE_PAGE_LINES,
  SAMPLE_PARAGRAPHS,
} from './sample';
import './style.css';

interface ProofState {
  paragraphsText: string;
  footnotesText: string;
  linesPerPage: number;
  oldStartsText: string;
  /** 改注前的对照稿 */
  baseline: LayoutResult | null;
}

const STORAGE_KEY = 'proof-paginator-state-v1';

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function initialState(): ProofState {
  return {
    paragraphsText: SAMPLE_PARAGRAPHS,
    footnotesText: SAMPLE_FOOTNOTES,
    linesPerPage: SAMPLE_PAGE_LINES,
    oldStartsText: SAMPLE_OLD_STARTS,
    baseline: null,
  };
}

function loadState(): ProofState {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return initialState();
    const parsed = JSON.parse(raw) as Partial<ProofState>;
    return {
      paragraphsText:
        typeof parsed.paragraphsText === 'string' ? parsed.paragraphsText : SAMPLE_PARAGRAPHS,
      footnotesText:
        typeof parsed.footnotesText === 'string' ? parsed.footnotesText : SAMPLE_FOOTNOTES,
      linesPerPage:
        typeof parsed.linesPerPage === 'number' && parsed.linesPerPage > 0
          ? parsed.linesPerPage
          : SAMPLE_PAGE_LINES,
      oldStartsText:
        typeof parsed.oldStartsText === 'string' ? parsed.oldStartsText : SAMPLE_OLD_STARTS,
      baseline: null,
    };
  } catch {
    return initialState();
  }
}

const state = loadState();

function persist(): void {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        paragraphsText: state.paragraphsText,
        footnotesText: state.footnotesText,
        linesPerPage: state.linesPerPage,
        oldStartsText: state.oldStartsText,
      }),
    );
  } catch {
    /* 隐私模式下忽略 */
  }
}

function currentInput(): LayoutInput {
  const paragraphs: Paragraph[] = parseParagraphs(state.paragraphsText);
  const footnotes: Footnote[] = parseFootnotes(state.footnotesText);
  return {
    paragraphs,
    footnotes,
    linesPerPage: state.linesPerPage,
    oldPageStarts: state.oldStartsText
      .split(/[\s,，、;；]+/u)
      .map((s) => s.trim())
      .filter(Boolean),
  };
}

function noteLineCount(footnote: Footnote): number {
  return footnote.lines.filter((line) => line.trim()).length;
}

/* ------------------------------------------------------------------ 渲染 */

function renderPage(
  page: LayoutResult['pages'][number],
  input: LayoutInput,
  repeatedLegacyStarts: ReadonlySet<string> = new Set(),
): string {
  const byId = new Map(input.footnotes.map((f) => [f.id.trim(), f]));
  const blocks = page.body
    .map((block) => {
      const lines = block.lines
        .map((line) => `<span class="body-line">${escapeHtml(line)}</span>`)
        .join('');
      const refs =
        block.footnoteRefs.length > 0
          ? `<div class="block-refs">引${block.footnoteRefs
              .map((id) => {
                const n = byId.get(id);
                const badge = n && page.sharedFootnoteIds.includes(id) ? ' ref--shared' : '';
                return `<span class="ref-id${badge}">${escapeHtml(id)}</span>`;
              })
              .join('')}</div>`
          : '';
      const mark = block.overflow
        ? `<div class="overflow-mark">此段连同脚注超过每页 ${input.linesPerPage} 行，无法整段排入</div>`
        : '';
      return `<article class="block${block.overflow ? ' block--overflow' : ''}">
        <div class="block-head"><span class="block-number">§${escapeHtml(block.number)}</span>${refs}</div>
        ${mark}
        <div class="block-lines">${lines}</div>
      </article>`;
    })
    .join('');

  const notes =
    page.footnoteIds.length === 0
      ? ''
      : `<div class="page-notes">
          <div class="notes-label">页底脚注 · ${page.footnoteLines} 行${
            page.sharedFootnoteIds.length > 0
              ? ` · ${page.sharedFootnoteIds.join('、')} 本页共用，只排一次`
              : ''
          }</div>
          <ol class="notes">${page.footnoteIds
            .map((id) => {
              const note = byId.get(id);
              const shared = page.sharedFootnoteIds.includes(id) ? ' note--shared' : '';
              const text = note
                ? note.lines
                    .filter((line) => line.trim())
                    .map((line) => `<span class="note-line">${escapeHtml(line)}</span>`)
                    .join('')
                : '<span class="note-missing">脚注表中没有这一条</span>';
              return `<li class="note${shared}" data-note="${escapeHtml(id)}">
                <span class="note-id">${escapeHtml(id)}</span>
                <span class="note-text">${text}</span>
              </li>`;
            })
            .join('')}</ol>
        </div>`;

  const legacyRepeated = page.keepsLegacyStart && repeatedLegacyStarts.has(page.startsWithParagraph);

  return `<section class="page${page.overflows ? ' page--overflow' : ''}" data-page="${page.number}">
    <header class="page-head">
      <span class="page-number">第 ${page.number} 页</span>
      <span class="page-start">页首 §${escapeHtml(page.startsWithParagraph)}</span>
      ${
        page.keepsLegacyStart
          ? `<span class="badge badge--legacy${legacyRepeated ? ' badge--legacy-repeat' : ''}"${
              legacyRepeated ? ' title="同一旧段号在多个页首出现；保留数按不同段号只计一次"' : ''
            }>旧稿页首${legacyRepeated ? '·同号重起' : ''}</span>`
          : ''
      }
      ${page.sharedFootnoteIds.length > 0 ? '<span class="badge badge--shared">含共用脚注</span>' : ''}
    </header>
    ${blocks}
    ${notes}
    <footer class="page-foot">
      正文 ${page.bodyLines} 行 · 脚注 ${page.footnoteLines} 行 ·
      <span class="${page.overflows ? 'over' : ''}">合计 ${page.totalLines} / ${input.linesPerPage} 行</span>
    </footer>
  </section>`;
}

function stat(label: string, value: string, tone = ''): string {
  return `<div class="stat ${tone}"><span class="stat-value">${value}</span><span class="stat-label">${escapeHtml(label)}</span></div>`;
}

function renderResult(result: LayoutResult, input: LayoutInput): string {
  const sharedPages = result.pages.filter((p) => p.sharedFootnoteIds.length > 0);
  const legacyLine = !result.legacyApplied
    ? result.legacyWithdrawnReason
      ? '旧校样已撤下'
      : '未参与（无旧页首）'
    : `${result.legacyRetained} / ${result.legacyTotal}`;

  const banner = result.legacyWithdrawnReason
    ? `<div class="banner banner--withdraw" role="status">
        <strong>旧校样已撤下</strong>
        <span>${escapeHtml(result.legacyWithdrawnReason)}</span>
        <span>下方按新行数试排，标红段落需人工拆段或放宽行数。</span>
      </div>`
    : '';

  const legacyDetail = result.legacyApplied
    ? `<div class="legacy-detail">
        <span class="legacy-detail__main">保住的旧页首段号（按不同段号计数）：<b>${
          result.legacyRetainedNumbers.length > 0
            ? result.legacyRetainedNumbers.map((n) => `§${escapeHtml(n)}`).join('、')
            : '无'
        }</b>（${result.legacyRetained}/${result.legacyTotal}）</span>
        ${
          result.repeatedLegacyStarts.length > 0
            ? `<span class="legacy-detail__repeat">同号重起：段号「${result.repeatedLegacyStarts
                .map(escapeHtml)
                .join('、')}」在多个页首出现；不同段号只计一次，分页已优先保住其余旧页首。</span>`
            : ''
        }
      </div>`
    : '';

  const warnings =
    result.warnings.length > 0
      ? `<ul class="warnings">${result.warnings.map((w) => `<li>⚠ ${escapeHtml(w)}</li>`).join('')}</ul>`
      : '';

  const baseline = state.baseline;
  let compare = '';
  if (baseline) {
    const delta = result.totalPages - baseline.totalPages;
    const deltaText = delta === 0 ? '总页数不变' : delta > 0 ? `多 ${delta} 页` : `少 ${-delta} 页`;
    compare = `<div class="compare">
      <span>对照稿 ${baseline.totalPages} 页 · 旧页首 ${baseline.legacyRetained}/${baseline.legacyTotal}（不同段号，保存时结果）</span>
      <span>现在 ${result.totalPages} 页 · 旧页首 ${result.legacyRetained}/${result.legacyTotal}（不同段号）</span>
      <span class="${delta > 0 ? 'change--bad' : 'change--ok'}">${deltaText}</span>
    </div>`;
  }

  const repeatedSet = new Set(result.repeatedLegacyStarts);
  const pagesHtml =
    input.paragraphs.length === 0
      ? '<div class="empty">还没有正文。按「## 段号 | 引用脚注」格式录入。</div>'
      : `<div class="pages">${result.pages
          .map((p) => renderPage(p, input, repeatedSet))
          .join('')}</div>`;

  return `<div class="results">
    <div class="summary">
      ${stat('总页数', String(result.totalPages), 'stat--primary')}
      ${stat('正文段数', String(input.paragraphs.length))}
      ${stat('旧页首保留·不同段号', legacyLine, result.legacyApplied ? 'stat--ok' : 'stat--muted')}
      ${stat('含共用脚注页', String(sharedPages.length))}
      ${stat(
        '装不下一页',
        result.overflowParagraphNumbers.length > 0
          ? `§${result.overflowParagraphNumbers.join('、§')}`
          : '无',
        result.overflowParagraphNumbers.length > 0 ? 'stat--bad' : '',
      )}
    </div>
    ${banner}
    ${compare}
    ${legacyDetail}
    ${warnings}
    ${pagesHtml}
  </div>`;
}

/* ------------------------------------------------------------------ 编辑面板 */

function footnoteEditor(footnotes: Footnote[]): string {
  return `<div class="footnote-editor">
    <div class="editor-head">
      <h2>脚注逐行文字</h2>
      <div class="editor-hint">每行 <code>编号 | 文字</code>，段间用 <code>/</code> 分行。改完点「重新试排」。</div>
    </div>
    <textarea id="footnotes" spellcheck="false" aria-label="脚注逐行文字">${escapeHtml(
      state.footnotesText,
    )}</textarea>
    <ul class="footnote-stats">
      ${footnotes
        .map(
          (f) =>
            `<li><span>${escapeHtml(f.id)}</span><span>${noteLineCount(f)} 行</span></li>`,
        )
        .join('')}
    </ul>
  </div>`;
}

function render(): void {
  const app = document.querySelector<HTMLDivElement>('#app');
  if (!app) return;
  const input = currentInput();
  const result = paginate(input);

  app.innerHTML = `<main class="shell">
    <header class="topbar">
      <div>
        <h1>校样分页台</h1>
        <p class="subtitle">改一条脚注，重排页底与分页：先求总页数最少，再尽量保住旧稿页首的不同段号；同号段落多次起头只计一个保留数。</p>
      </div>
      <div class="top-actions">
        <button id="layout" class="button button--primary">重新试排</button>
        <button id="baseline" class="button">存为对照稿</button>
        <button id="reset" class="button button--ghost">恢复样例</button>
      </div>
    </header>

    <section class="settings">
      <label class="field">
        <span>每页行数上限</span>
        <input id="linesPerPage" type="number" min="1" step="1" value="${input.linesPerPage}" />
      </label>
      <label class="field field--wide">
        <span>旧稿页首段号</span>
        <input id="oldStarts" type="text" value="${escapeHtml(state.oldStartsText)}" />
      </label>
      <div class="settings-note">正文与脚注的行数合计不得超过上限；旧页首按段号匹配，同号段落的保留数按<b>不同段号</b>计数。</div>
    </section>

    <section class="workspace">
      <div class="editor">
        <div class="editor-head">
          <h2>正文（已断行）</h2>
          <div class="editor-hint">每段以 <code>## 段号 | 引用脚注</code> 起头，其下每行一个排版行。</div>
        </div>
        <textarea id="paragraphs" spellcheck="false" aria-label="正文已断行段落">${escapeHtml(
          state.paragraphsText,
        )}</textarea>
      </div>
      <div class="editor">
        ${footnoteEditor(input.footnotes)}
      </div>
    </section>

    <section class="result-panel">
      ${renderResult(result, input)}
    </section>
  </main>`;
  bindEvents();
}

/* ------------------------------------------------------------------ 交互 */

function readEditors(): void {
  const paragraphs = document.querySelector<HTMLTextAreaElement>('#paragraphs');
  const footnotes = document.querySelector<HTMLTextAreaElement>('#footnotes');
  const lines = document.querySelector<HTMLInputElement>('#linesPerPage');
  const starts = document.querySelector<HTMLInputElement>('#oldStarts');
  if (paragraphs) state.paragraphsText = paragraphs.value;
  if (footnotes) state.footnotesText = footnotes.value;
  if (lines) {
    const value = Math.floor(Number(lines.value));
    state.linesPerPage = Number.isFinite(value) && value > 0 ? value : SAMPLE_PAGE_LINES;
  }
  if (starts) state.oldStartsText = starts.value;
}

function bindEvents(): void {
  document.querySelector<HTMLButtonElement>('#layout')?.addEventListener('click', () => {
    readEditors();
    persist();
    render();
  });

  document.querySelector<HTMLButtonElement>('#baseline')?.addEventListener('click', () => {
    readEditors();
    state.baseline = paginate(currentInput());
    persist();
    render();
  });

  document.querySelector<HTMLButtonElement>('#reset')?.addEventListener('click', () => {
    const fresh = initialState();
    state.paragraphsText = fresh.paragraphsText;
    state.footnotesText = fresh.footnotesText;
    state.linesPerPage = fresh.linesPerPage;
    state.oldStartsText = fresh.oldStartsText;
    state.baseline = null;
    persist();
    render();
  });

  // 行数上限与旧页首改动后立即重排，便于边改边看
  for (const id of ['#linesPerPage', '#oldStarts'] as const) {
    document.querySelector<HTMLInputElement>(id)?.addEventListener('change', () => {
      readEditors();
      persist();
      render();
    });
  }
}

render();
