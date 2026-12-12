import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import { config } from './config.js';

interface StoredState {
  cookies: Parameters<BrowserContext['addCookies']>[0];
  origins: Array<{ origin: string; localStorage: Array<{ name: string; value: string }> }>;
}

export interface Session {
  context: BrowserContext;
  page: Page;
  close(): Promise<void>;
}

/**
 * 打开（或附着到）一个真实的 Chrome。
 *
 * 注意：Chrome 136 起禁止在默认用户目录上开着远程调试端口，所以这里用独立的
 * userDataDir 启动真正的 Chrome（channel: chrome），首次手动登录一次即可长期复用。
 */
export async function openSession(): Promise<Session> {
  const context: BrowserContext = config.cdpEndpoint
    ? await connectExistingContext(config.cdpEndpoint)
    : await chromium.launchPersistentContext(config.userDataDir, {
        channel: 'chrome',
        headless: config.headless,
        viewport: null,
        slowMo: config.slowMo,
        acceptDownloads: true,
        args: ['--start-maximized', '--disable-blink-features=AutomationControlled'],
      });

  const page = await pickPage(context);
  await restoreState(context);

  return {
    context,
    page,
    async close() {
      // 附着模式下绝不关闭用户自己的浏览器
      if (config.cdpEndpoint) return;
      await context.close();
    },
  };
}

async function connectExistingContext(endpoint: string): Promise<BrowserContext> {
  const browser = await chromium.connectOverCDP(endpoint);
  const context = browser.contexts()[0];
  if (!context) throw new Error(`已连上 ${endpoint}，但没有可用的浏览器上下文`);
  return context;
}

async function pickPage(context: BrowserContext): Promise<Page> {
  const host = new URL(config.baseUrl).host;
  const pages = context.pages();
  return pages.find((p) => p.url().includes(host)) ?? pages[0] ?? (await context.newPage());
}

/**
 * 把登录态备份注入到新会话。
 * 只靠 Chrome 自己把 Cookie 刷盘并不可靠（异常退出、多实例都会丢），
 * 所以登录成功后额外存一份 storageState，每次启动再灌回去。
 */
async function restoreState(context: BrowserContext): Promise<void> {
  const state = await loadState();
  if (!state) return;

  await context.addCookies(state.cookies).catch(() => undefined);
  await context.addInitScript((origins) => {
    const hit = origins.find((o) => o.origin === location.origin);
    if (!hit) return;
    for (const item of hit.localStorage) {
      try {
        localStorage.setItem(item.name, item.value);
      } catch {
        // 配额或安全策略限制，忽略该项
      }
    }
  }, state.origins);
}

export async function saveState(context: BrowserContext): Promise<string> {
  await mkdir(dirname(config.statePath), { recursive: true });
  await context.storageState({ path: config.statePath });
  return config.statePath;
}

async function loadState(): Promise<StoredState | null> {
  try {
    return JSON.parse(await readFile(config.statePath, 'utf8')) as StoredState;
  } catch {
    return null;
  }
}
