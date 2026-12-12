import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Locator, Page } from 'playwright-core';
import { config } from './config.js';
import { resolve, type Target } from './locate.js';
import { snapshotPage } from './snapshot.js';

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

export type Step =
  | { action: 'goto'; url: string }
  | { action: 'click'; target: Target; timeout?: number; optional?: boolean }
  | { action: 'fill'; target: Target; value: string; timeout?: number }
  | { action: 'select'; target: Target; value: string }
  | { action: 'check'; target: Target }
  | { action: 'press'; key: string }
  | { action: 'waitFor'; target: Target; timeout?: number }
  | { action: 'assertVisible'; target: Target; timeout?: number; message?: string }
  | { action: 'sleep'; ms: number }
  | { action: 'snapshot'; out?: string }
  | { action: 'screenshot'; out?: string }
  | { action: 'log'; message: string };

export interface FlowFile {
  name?: string;
  _note?: string;
  steps: Step[];
}

export interface RunOptions {
  /** 出错后继续跑剩下的步骤（默认 false，出错即停） */
  continueOnError?: boolean;
}

export async function runFlow(page: Page, flow: FlowFile, options: RunOptions = {}): Promise<{ ok: boolean }> {
  const steps = flow.steps ?? [];
  console.log(`\n▶ 流程「${flow.name ?? 'unnamed'}」，共 ${steps.length} 步\n`);

  for (const [index, step] of steps.entries()) {
    const label = `[${index + 1}/${steps.length}] ${step.action}${describe(step)}`;
    try {
      await execute(page, step);
      console.log(`✓ ${label}`);
    } catch (error) {
      const detail = await captureFailure(page, index);
      console.error(`✗ ${label}`);
      console.error(error instanceof Error ? error.message : String(error));
      console.error(`\n失败现场已保存：${detail}`);
      if (!options.continueOnError) return { ok: false };
    }
  }

  return { ok: true };
}

async function execute(page: Page, step: Step): Promise<void> {
  switch (step.action) {
    case 'goto':
      await page.goto(step.url.startsWith('http') ? step.url : new URL(step.url, config.baseUrl).toString(), {
        waitUntil: 'domcontentloaded',
        timeout: 60_000,
      });
      await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => undefined);
      return;

    case 'click': {
      try {
        const locator = await resolve(page, step.target);
        await locator.click({ timeout: step.timeout ?? 15_000 });
      } catch (error) {
        if (!step.optional) throw error;
        console.log(`  跳过（页面上没有）：${JSON.stringify(step.target)}`);
      }
      return;
    }

    case 'fill': {
      const locator = await resolve(page, step.target);
      try {
        await locator.fill(step.value, { timeout: step.timeout ?? 8_000 });
      } catch {
        // Monaco / CodeMirror / contenteditable 不能直接 fill，退回「聚焦 + 全选 + 粘贴」
        await locator.click({ timeout: 8_000 });
        await page.keyboard.press(`${MOD}+A`);
        await page.keyboard.insertText(step.value);
      }
      return;
    }

    case 'select': {
      const locator = await resolve(page, step.target);
      const tagName = await locator.evaluate((el) => el.tagName.toLowerCase());
      if (tagName === 'select') {
        await locator.selectOption({ label: step.value });
        return;
      }
      // 组件库的下拉：先点开，再点同名选项
      await locator.click({ timeout: 15_000 });
      const option = page.getByRole('option', { name: step.value, exact: false }).first();
      await option.click({ timeout: 10_000 });
      return;
    }

    case 'check': {
      const locator = await resolve(page, step.target);
      await locator.check({ timeout: 10_000 });
      return;
    }

    case 'press':
      await page.keyboard.press(step.key);
      return;

    case 'waitFor': {
      const locator = await resolve(page, step.target);
      await locator.waitFor({ state: 'visible', timeout: step.timeout ?? 30_000 });
      return;
    }

    case 'assertVisible': {
      const locator = await resolve(page, step.target);
      try {
        await locator.waitFor({ state: 'visible', timeout: step.timeout ?? 30_000 });
      } catch {
        throw new Error(step.message ?? `断言失败：元素未出现 ${JSON.stringify(step.target)}`);
      }
      return;
    }

    case 'sleep':
      await page.waitForTimeout(step.ms);
      return;

    case 'snapshot': {
      const snapshot = await snapshotPage(page);
      const file = join(config.artifactsDir, step.out ?? `snapshot-${Date.now()}.json`);
      await mkdir(config.artifactsDir, { recursive: true });
      await writeFile(file, JSON.stringify(snapshot, null, 2), 'utf8');
      console.log(`  页面快照 → ${file}（${snapshot.nodes.length} 个可交互元素）`);
      return;
    }

    case 'screenshot': {
      await mkdir(config.artifactsDir, { recursive: true });
      const file = join(config.artifactsDir, step.out ?? `shot-${Date.now()}.png`);
      await page.screenshot({ path: file });
      console.log(`  截图 → ${file}`);
      return;
    }

    case 'log':
      console.log(`  ${step.message}`);
      return;

    default:
      throw new Error(`未知动作：${JSON.stringify(step)}`);
  }
}

function describe(step: Step): string {
  if ('target' in step) {
    const t = step.target;
    return ` ${t.label ?? t.text ?? t.placeholder ?? t.testid ?? t.css ?? ''}`;
  }
  if (step.action === 'goto') return ` ${step.url}`;
  if (step.action === 'press') return ` ${step.key}`;
  if (step.action === 'log') return ` ${step.message}`;
  if (step.action === 'sleep') return ` ${step.ms}ms`;
  return '';
}

async function captureFailure(page: Page, index: number): Promise<string> {
  await mkdir(config.artifactsDir, { recursive: true });
  const stamp = `step-${index + 1}`;
  const shot = join(config.artifactsDir, `${stamp}.png`);
  const snap = join(config.artifactsDir, `${stamp}.json`);

  await page.screenshot({ path: shot, fullPage: false }).catch(() => undefined);
  await snapshotPage(page)
    .then((s) => writeFile(snap, JSON.stringify(s, null, 2), 'utf8'))
    .catch(() => undefined);

  return `${shot}\n${snap}`;
}
