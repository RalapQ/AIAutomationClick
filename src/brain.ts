import type { Page } from 'playwright-core';
import { config } from './config.js';
import { resolve, type Target } from './locate.js';

/** 页面处于已登录状态：不在登录页，且没有「可见的」密码输入框。 */
export async function isLoggedIn(page: Page): Promise<boolean> {
  if (/\/login|\/sign-in|\/signin/i.test(page.url())) return false;
  // 只算可见的，避免隐藏的登录弹层把已登录状态误判成未登录
  return (await page.locator('input[type="password"]:visible').count()) === 0;
}

export async function waitForLogin(page: Page, timeoutMs = config.loginTimeoutMs): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isLoggedIn(page)) return true;
    await page.waitForTimeout(1000);
  }
  return false;
}

export async function goto(page: Page, pathOrUrl: string): Promise<void> {
  const url = pathOrUrl.startsWith('http') ? pathOrUrl : new URL(pathOrUrl, config.baseUrl).toString();
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  // SPA 常驻轮询连接，networkidle 不一定能达成，失败忽略
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => undefined);
}

/** 当前页面的导航项，用于确认站点结构是否变化。 */
export async function listNavigation(page: Page): Promise<string[]> {
  const items = await page
    .locator('nav a, [role="navigation"] a, [role="tab"], header a')
    .evaluateAll((els) =>
      els
        .map((el) => (el as HTMLElement).innerText.replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .slice(0, 40),
    )
    .catch(() => [] as string[]);
  return [...new Set(items)];
}

export async function waitVisible(page: Page, target: Target, timeoutMs = 30_000): Promise<void> {
  const locator = await resolve(page, target);
  await locator.waitFor({ state: 'visible', timeout: timeoutMs });
}
