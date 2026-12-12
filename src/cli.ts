import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { config } from './config.js';
import { openSession, saveState } from './browser.js';
import { goto, isLoggedIn, listNavigation, waitForLogin } from './brain.js';
import { formatSnapshot, snapshotPage } from './snapshot.js';
import { runFlow, type FlowFile } from './flow.js';

const HELP = `
brain — macOS Chrome 上操作 platform.worldquantbrain.com

用法:
  npm run brain login                    首次登录（含 2FA），登录态存入专用 Chrome 配置目录
  npm run brain status                   检查登录状态与导航结构
  npm run brain open                     常驻模式：开一个窗口并把调试端口挂住，后续命令都附着到它
  npm run brain inspect [--url=/simulate] [--out=ui.json]
                                         导出当前页所有可交互元素，用来写流程脚本
  npm run brain run flows/brain-simulate.flow.json [--keep-open] [--continue-on-error]
                                         执行声明式流程

环境变量:
  BRAIN_PROFILE_DIR   Chrome 配置目录（默认 ~/.brain-agent/chrome-profile）
  BRAIN_CDP_ENDPOINT  附着到已开调试端口的 Chrome，如 http://127.0.0.1:9222
  BRAIN_HEADLESS=1    无头运行（登录别用）
  BRAIN_SLOWMO        每步减速毫秒（默认 120）
  BRAIN_ARTIFACTS     失败截图/快照目录（默认 ./artifacts）
`;

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    options: {
      url: { type: 'string' },
      out: { type: 'string' },
      'keep-open': { type: 'boolean', default: false },
      'continue-on-error': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  const command = positionals[0] ?? 'help';
  const keepOpen = values['keep-open'] === true;

  if (values.help || command === 'help') {
    console.log(HELP);
    return;
  }

  if (command === 'open') {
    await cmdOpen();
    return;
  }

  const session = await openSession();
  if (session.attached) {
    console.log('（已附着到常驻 Chrome 窗口，命令结束后不会关闭浏览器）');
  }

  try {
    switch (command) {
      case 'login':
        await cmdLogin(session);
        break;

      case 'status':
        await cmdStatus(session.page);
        break;

      case 'inspect':
        await cmdInspect(session.page, values.url as string | undefined, values.out as string | undefined);
        break;

      case 'run': {
        const file = positionals[1];
        if (!file) throw new Error('缺少流程文件，例如：npm run brain run flows/brain-simulate.flow.json');
        await cmdRun(session.page, file, values['continue-on-error'] === true);
        break;
      }

      default:
        console.log(HELP);
    }

    if (keepOpen && !config.cdpEndpoint) {
      console.log('\n浏览器保持打开，按 Ctrl+C 退出。');
      await new Promise(() => undefined);
    }
  } finally {
    if (!keepOpen) await session.close();
  }

  if (session.attached && !keepOpen) {
    // 附着模式下 Playwright 的 CDP 长连接会挂住事件循环，主动退出；
    // 断开的只是调试连接，Chrome 窗口本身不受影响。
    process.exit(process.exitCode ?? 0);
  }
}

async function cmdOpen(): Promise<void> {
  const session = await openSession({ launchWithDebugPort: config.debugPort });
  await goto(session.page, '/');

  console.log(`Chrome 已常驻，调试端口 ${config.debugPort}。`);
  console.log('这个窗口不要关，其它命令会自动附着上来；需要停下时按 Ctrl+C。\n');

  if (!(await isLoggedIn(session.page))) {
    console.log('当前未登录，请在这个窗口里完成登录，然后另开一个终端跑 npm run brain -- status。');
  }

  // 保持进程存活，浏览器窗口就不会被关掉
  await new Promise(() => undefined);
}

async function cmdLogin(session: import('./browser.js').Session): Promise<void> {
  const { page } = session;
  await goto(page, '/');

  if (await isLoggedIn(page)) {
    const saved = await saveState(session.context);
    console.log(`已登录，登录态已同步到 ${saved}`);
    return;
  }

  console.log('请在「刚刚弹出的这个」Chrome 窗口内完成登录（账号密码 + 可能的 2FA）。');
  console.log('注意：你日常使用的 Chrome 不算，必须是脚本拉起的这个窗口。');
  console.log('若希望登录后窗口不关闭，请先跑 npm run brain -- open，再回来跑 login。');
  console.log(`最多等待 ${Math.round(config.loginTimeoutMs / 1000)} 秒…\n`);

  const ok = await waitForLogin(page);
  if (!ok) throw new Error('等待登录超时，未检测到已登录状态');

  const saved = await saveState(session.context);
  console.log('\n登录成功，登录态已备份：');
  console.log(`  ${saved}`);
  console.log(`  ${config.userDataDir}`);
}

async function cmdStatus(page: import('playwright-core').Page): Promise<void> {
  await goto(page, '/');
  console.log(`当前地址：${page.url()}`);
  console.log(`登录状态：${(await isLoggedIn(page)) ? '已登录' : '未登录'}`);

  const nav = await listNavigation(page);
  if (nav.length > 0) {
    console.log('\n可见导航项：');
    for (const item of nav) console.log(`  · ${item}`);
  }
}

async function cmdInspect(
  page: import('playwright-core').Page,
  pathOrUrl: string | undefined,
  out: string | undefined,
): Promise<void> {
  await goto(page, pathOrUrl ?? '/');
  if (pathOrUrl && !(await isLoggedIn(page))) {
    console.log('⚠ 当前未登录，已被重定向到登录页；先跑 npm run brain -- login 再采集。\n');
  }
  const snapshot = await snapshotPage(page);
  console.log(formatSnapshot(snapshot));

  await mkdir(config.artifactsDir, { recursive: true });
  const file = join(config.artifactsDir, out ?? `ui-${Date.now()}.json`);
  await writeFile(file, JSON.stringify(snapshot, null, 2), 'utf8');
  console.log(`\n已保存：${file}`);
}

async function cmdRun(page: import('playwright-core').Page, file: string, continueOnError: boolean): Promise<void> {
  const flow = JSON.parse(await readFile(file, 'utf8')) as FlowFile;
  if (!(await isLoggedIn(page))) {
    throw new Error('当前未登录，请先运行：npm run brain login');
  }

  const { ok } = await runFlow(page, flow, { continueOnError });
  if (!ok) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`\n${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
