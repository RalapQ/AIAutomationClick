import type { Locator, Page } from 'playwright-core';
import { formatSnapshot, snapshotPage, type PageSnapshot } from './snapshot.js';

type Role = Parameters<Page['getByRole']>[0];

export interface Target {
  /** 输入框的 label / 下拉框的标题文字，最常用 */
  label?: string;
  /** 按钮、链接、选项的可见文字 */
  text?: string;
  placeholder?: string;
  role?: string;
  testid?: string;
  css?: string;
}

/**
 * 按「越稳定越优先」的顺序尝试多种定位方式：
 * data-testid → css → label → placeholder → role+name → 各种 role → 纯文本。
 * 任一策略命中唯一可见元素即返回，全部失败时抛出带候选清单的错误。
 */
export async function resolve(page: Page, target: Target | undefined): Promise<Locator> {
  if (!target || Object.keys(target).length === 0) {
    throw new Error('步骤缺少 target 定位条件');
  }

  const strategies: Array<[string, Locator]> = [];
  const name = target.label ?? target.text ?? target.placeholder ?? '';

  if (target.testid) strategies.push(['data-testid', page.getByTestId(target.testid)]);
  if (target.css) strategies.push(['css', page.locator(target.css)]);
  if (target.label) {
    strategies.push(['label', page.getByLabel(target.label, { exact: false })]);
    strategies.push(['placeholder', page.getByPlaceholder(target.label)]);
  }
  if (target.placeholder) strategies.push(['placeholder', page.getByPlaceholder(target.placeholder)]);
  if (target.role) {
    strategies.push([`role=${target.role}`, page.getByRole(target.role as Role, name ? { name } : {})]);
  }
  if (target.text) {
    strategies.push(['role=button', page.getByRole('button', { name: target.text })]);
    strategies.push(['role=link', page.getByRole('link', { name: target.text })]);
    strategies.push(['role=tab', page.getByRole('tab', { name: target.text })]);
    strategies.push(['role=option', page.getByRole('option', { name: target.text })]);
    strategies.push(['role=menuitem', page.getByRole('menuitem', { name: target.text })]);
    strategies.push(['text', page.getByText(target.text, { exact: false })]);
  }

  for (const [, locator] of strategies) {
    const count = await locator.count().catch(() => 0);
    if (count === 0) continue;
    if (count === 1) return locator;

    // 命中多个时优先取可见的那个（隐藏的重复节点很常见）
    for (let i = 0; i < count; i += 1) {
      const candidate = locator.nth(i);
      if (await candidate.isVisible().catch(() => false)) return candidate;
    }
    return locator.first();
  }

  throw new Error(buildNotFoundMessage(target, strategies.map(([kind]) => kind), page.url(), await snapshotPage(page)));
}

function buildNotFoundMessage(target: Target, tried: string[], url: string, snapshot: PageSnapshot): string {
  const candidates = formatSnapshot({ ...snapshot, nodes: snapshot.nodes.slice(0, 60) });
  return [
    `找不到元素：${JSON.stringify(target)}`,
    `已尝试的定位方式：${tried.join(', ')}`,
    `当前页面：${url}`,
    '',
    '页面中当前可见的可交互元素（前 60 个，可据此改用 text / label / css）：',
    candidates,
  ].join('\n');
}
