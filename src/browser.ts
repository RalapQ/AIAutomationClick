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
  /** true 表示这次是附着到已存在的窗口，close() 不会关浏览器 */
  attached: boolean;
  close(): Promise<void>;
}

export interface SessionOptions {
  /** 给 `brain open` 用：新开窗口并暴露调试端口，供后续命令附着 */
  launchWithDebugPort?: number;
}

/**
 * 打开（或附着到）一个真实的 Chrome。
 *
 * 优先级：BRAIN_CDP_ENDPOINT → 本地 9222 上已常驻的窗口 → 新启动一个。
 * 附着模式下命令执行完不会关窗口，登录态和会话一直保留。
 */
export async function openSession(options: SessionOptions = {}): Promise<Session> {
  const attachUrl =
    config.cdpEndpoint ?? (options.launchWithDebugPort ? undefined : await detectAttachable());

  let context: BrowserContext;

  if (attachUrl) {
    context = await connectExistingContext(attachUrl);
  } else {
    const debugArgs = options.launchWithDebugPort
      ? [`--remote-debugging-port=${options.launchWithDebugPort}`, '--remote-allow-origins=*']
      : [];
    context = await chromium.launchPersistentContext(config.userDataDir, {
      channel: 'chrome',
      headless: config.headless,
      viewport: null,
      slowMo: config.slowMo,
      acceptDownloads: true,
      args: ['--start-maximized', '--disable-blink-features=AutomationControlled', ...debugArgs],
    });
  }

  const page = await pickPage(context);
  await restoreState(context);

  return {
    context,
    page,
    attached: Boolean(attachUrl),
    async close() {
      // 附着模式下绝不关闭用户的浏览器
      if (attachUrl) return;
      await context.close();
    },
  };
}

/** 探测本地是否已经有常驻窗口在监听调试端口。 */
async function detectAttachable(): Promise<string | undefined> {
  const url = `http://127.0.0.1:${config.debugPort}`;
  try {
    const response = await fetch(`${url}/json/version`, { signal: AbortSignal.timeout(800) });
    return response.ok ? url : undefined;
  } catch {
    return undefined;
  }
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
