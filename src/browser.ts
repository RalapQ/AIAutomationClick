import { chromium, type BrowserContext, type Page } from 'playwright-core';
import { config } from './config.js';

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
