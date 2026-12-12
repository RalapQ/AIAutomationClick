import type { Page } from 'playwright-core';

export interface UiNode {
  i: number;
  tag: string;
  role: string;
  type: string;
  name: string;
  value: string;
  id: string;
  testid: string;
  rect: { x: number; y: number; w: number; h: number };
  disabled: boolean;
  href: string;
}

export interface PageSnapshot {
  url: string;
  title: string;
  nodes: UiNode[];
}

/** 抽取当前页面所有可见的可交互元素，用于写选择器 / 给模型做决策依据。 */
export async function snapshotPage(page: Page): Promise<PageSnapshot> {
  return page.evaluate(() => {
    const SELECTOR = [
      'a',
      'button',
      'input',
      'textarea',
      'select',
      '[role="button"]',
      '[role="link"]',
      '[role="tab"]',
      '[role="menuitem"]',
      '[role="checkbox"]',
      '[role="radio"]',
      '[role="combobox"]',
      '[role="option"]',
      '[contenteditable="true"]',
    ].join(',');

    const nodes: UiNode[] = [];

    for (const el of Array.from(document.querySelectorAll(SELECTOR))) {
      const rect = el.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;

      const style = window.getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) continue;

      const tag = el.tagName.toLowerCase();
      const aria = el.getAttribute('aria-label') ?? el.getAttribute('title') ?? '';
      const text = ((el as HTMLElement).innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
      const placeholder = (el as HTMLInputElement).placeholder ?? '';
      const name = aria || text || placeholder;

      const isField = tag === 'input' || tag === 'textarea' || tag === 'select';
      if (!name && !isField) continue;

      nodes.push({
        i: nodes.length,
        tag,
        role: el.getAttribute('role') ?? '',
        type: (el as HTMLInputElement).type ?? '',
        name,
        value: ((el as HTMLInputElement).value ?? '').slice(0, 60),
        id: el.id ?? '',
        testid: el.getAttribute('data-testid') ?? '',
        rect: {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          w: Math.round(rect.width),
          h: Math.round(rect.height),
        },
        disabled: (el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true',
        href: (el as HTMLAnchorElement).href ?? '',
      });

      if (nodes.length >= 400) break;
    }

    return { url: location.href, title: document.title, nodes };
  });
}

/** 拍平成便于人读 / 便于喂给模型的一行一元素文本。 */
export function formatSnapshot(snapshot: PageSnapshot): string {
  const lines = snapshot.nodes.map((n) => {
    const meta = [n.tag, n.role && `role=${n.role}`, n.type && `type=${n.type}`, n.testid && `[${n.testid}]`, n.id && `#${n.id}`]
      .filter(Boolean)
      .join(' ');
    const value = n.value ? ` = "${n.value}"` : '';
    const disabled = n.disabled ? ' (disabled)' : '';
    return `${String(n.i).padStart(3)}  ${meta.padEnd(30)} "${n.name}"${value}${disabled}  @${n.rect.x},${n.rect.y} ${n.rect.w}x${n.rect.h}`;
  });

  return [`url:   ${snapshot.url}`, `title: ${snapshot.title}`, '', ...lines].join('\n');
}
