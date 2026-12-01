// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { DUP_FOOTNOTES, DUP_OLD_STARTS, DUP_PAGE_LINES, DUP_PARAGRAPHS } from './dup-sample';

async function mount(): Promise<void> {
  localStorage.clear();
  document.body.innerHTML = '<div id="app"></div>';
  // app.ts 在导入时立即渲染，因此每次重新导入前先重置模块缓存
  const vitest = await import('vitest');
  vitest.vi.resetModules();
  await import('./app');
}

function pages(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('.page')];
}

describe('校样页面', () => {
  beforeEach(async () => {
    document.body.innerHTML = '<div id="app"></div>';
  });

  it('初始样例渲染 6 页，页底脚注同页只出现一次', async () => {
    await mount();
    const ps = pages();
    expect(ps).toHaveLength(6);
    expect(document.querySelector('.stat--primary .stat-value')?.textContent).toBe('6');

    for (const page of ps) {
      const notes = [...page.querySelectorAll<HTMLElement>('.note')];
      const ids = notes.map((n) => n.dataset.note ?? '');
      expect(ids.length).toBe(new Set(ids).size);
    }

    // 第 1 页两段都引 n1，页底只排一条 n1
    const first = ps[0];
    expect([...first.querySelectorAll('.ref-id')].map((e) => e.textContent)).toEqual([
      'n1',
      'n1',
      'n2',
    ]);
    expect([...first.querySelectorAll('.note-id')].map((e) => e.textContent)).toEqual([
      'n1',
      'n2',
    ]);
    expect(first.querySelector('.notes-label')?.textContent).toContain('本页共用，只排一次');
    // 正文 7 行 + 脚注 4 行 = 11 行，未超 12 行；按引用次数会算成 14 行
    expect(first.querySelector('.page-foot')?.textContent?.replace(/\s+/g, ' ')).toContain(
      '合计 11 / 12 行',
    );
  });

  it('改 n1 为 5 行后重排为 7 页，旧页首命中数下降', async () => {
    await mount();
    const notes = document.querySelector<HTMLTextAreaElement>('#footnotes')!;
    notes.value = notes.value.replace(
      /n1 \| .*/,
      'n1 | 一 / 二 / 三 / 四 / 五',
    );
    document.querySelector<HTMLButtonElement>('#layout')!.click();
    expect(pages()).toHaveLength(7);
    expect(document.querySelector('.stat--primary .stat-value')?.textContent).toBe('7');
    const foot = pages()[0].querySelector('.page-foot')?.textContent ?? '';
    expect(foot).not.toMatch(/合计 (13|14|15)/); // 未把 n1 重复计行
    expect(pages()[0].querySelector('.page-foot')?.textContent).toContain('合计 9 / 12 行');
  });

  it('改 n1 为 8 行后第 2 段装不下：标红该段并撤下旧校样', async () => {
    await mount();
    const notes = document.querySelector<HTMLTextAreaElement>('#footnotes')!;
    notes.value = notes.value.replace(/n1 \| .*/, 'n1 | 一 / 二 / 三 / 四 / 五 / 六 / 七 / 八');
    document.querySelector<HTMLButtonElement>('#layout')!.click();

    const banner = document.querySelector('.banner--withdraw');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain('旧校样已撤下');
    expect(banner?.textContent).toContain('第 2 段');

    const overflowBlock = document.querySelector('.block--overflow');
    expect(overflowBlock).not.toBeNull();
    expect(overflowBlock?.querySelector('.block-number')?.textContent).toBe('§2');
    expect(overflowBlock?.querySelector('.overflow-mark')?.textContent).toContain(
      '无法整段排入',
    );

    // 旧校样撤下后不再出现旧页首徽标
    expect(document.querySelectorAll('.badge--legacy')).toHaveLength(0);
    expect(document.querySelector('.stat--muted .stat-value')?.textContent).toBe(
      '旧校样已撤下',
    );
  });

  it('改行数上限立即重排，且可存对照稿比较', async () => {
    await mount();
    const lines = document.querySelector<HTMLInputElement>('#linesPerPage')!;
    lines.value = '11';
    lines.dispatchEvent(new Event('change'));
    expect(document.querySelector('.stat--primary .stat-value')?.textContent).toBe('7');

    document.querySelector<HTMLButtonElement>('#baseline')!.click();
    expect(document.querySelector('.compare')?.textContent).toContain('对照稿 7 页');

    const notes = document.querySelector<HTMLTextAreaElement>('#footnotes')!;
    notes.value = notes.value.replace(/n1 \| .*/, 'n1 | 一 / 二 / 三 / 四 / 五');
    document.querySelector<HTMLButtonElement>('#layout')!.click();
    expect(document.querySelector('.compare')?.textContent).toContain('多 1 页');
  });

  it('恢复样例按钮清空改注', async () => {
    await mount();
    const notes = document.querySelector<HTMLTextAreaElement>('#footnotes')!;
    notes.value = 'n1 | 只剩一条';
    document.querySelector<HTMLButtonElement>('#layout')!.click();
    expect(document.querySelector('.warnings')?.textContent).toContain('n2');

    document.querySelector<HTMLButtonElement>('#reset')!.click();
    expect(pages()).toHaveLength(6);
    expect(document.querySelector('.warnings')).toBeNull();
  });

  it('重号稿实际试排：存为对照后改注，对照定格保存时计数，试排按不同段号更新', async () => {
    await mount();
    const paragraphs = document.querySelector<HTMLTextAreaElement>('#paragraphs')!;
    const notes = document.querySelector<HTMLTextAreaElement>('#footnotes')!;
    const starts = document.querySelector<HTMLInputElement>('#oldStarts')!;
    const lines = document.querySelector<HTMLInputElement>('#linesPerPage')!;
    paragraphs.value = DUP_PARAGRAPHS;
    notes.value = DUP_FOOTNOTES;
    starts.value = DUP_OLD_STARTS;
    lines.value = String(DUP_PAGE_LINES);
    document.querySelector<HTMLButtonElement>('#layout')!.click();

    // 修复后的试排：同样 4 页，页首序列 5,3,5,7 —— §7 保住，不再两页同起 §3
    expect(pages()).toHaveLength(4);
    expect(document.querySelector('.stat--primary .stat-value')?.textContent).toBe('4');
    expect(document.querySelector('.stat--ok .stat-value')?.textContent).toBe('2 / 2');
    const startTexts = () =>
      [...document.querySelectorAll('.page-start')].map((e) =>
        (e.textContent ?? '').replace(/\s+/g, ''),
      );
    expect(startTexts()).toEqual(['页首§5', '页首§3', '页首§5', '页首§7']);
    expect(document.querySelector('.legacy-detail')?.textContent).toContain('§3、§7');
    expect(document.querySelectorAll('.badge--legacy')).toHaveLength(2);
    expect(document.querySelectorAll('.badge--legacy-repeat')).toHaveLength(0);
    // 重号提示出现在警告区
    expect(document.querySelector('.warnings')?.textContent).toContain('段号「3」在正文中出现 2 次');

    // 存为对照稿：定格保存当下的 4 页 / 2/2
    document.querySelector<HTMLButtonElement>('#baseline')!.click();
    let compare = document.querySelector('.compare')?.textContent ?? '';
    expect(compare).toContain('对照稿 4 页');
    expect(compare).toContain('旧页首 2/2');

    // 改注：d3 由 1 行增为 4 行，重新试排 → 5 页。
    // 存对照后的 render 会重建编辑区，需重新查询新的 #footnotes 元素。
    const notesAfterBaseline = document.querySelector<HTMLTextAreaElement>('#footnotes')!;
    notesAfterBaseline.value = DUP_FOOTNOTES.replace(
      /d3 \| .*/u,
      'd3 | 尾注一。/ 尾注二。/ 尾注三。/ 尾注四。',
    );
    document.querySelector<HTMLButtonElement>('#layout')!.click();

    expect(pages()).toHaveLength(5);
    expect(document.querySelector('.stat--primary .stat-value')?.textContent).toBe('5');
    expect(document.querySelector('.stat--ok .stat-value')?.textContent).toBe('2 / 2');
    expect(startTexts()[4]).toBe('页首§3');
    compare = document.querySelector('.compare')?.textContent ?? '';
    // 对照稿仍保留保存时的结果（4 页 / 2/2），当前结果按新行数重选
    expect(compare).toContain('对照稿 4 页 · 旧页首 2/2');
    expect(compare).toContain('现在 5 页 · 旧页首 2/2');
    expect(compare).toContain('多 1 页');
    // 第二个 §3 成为第 5 页页首：同号重起被标出，但保留数仍按不同段号为 2
    expect(document.querySelector('.legacy-detail__repeat')?.textContent).toContain('段号「3」');
    expect(document.querySelectorAll('.badge--legacy-repeat')).toHaveLength(2);
    expect(document.querySelectorAll('.badge--legacy')).toHaveLength(3);
  });
});
