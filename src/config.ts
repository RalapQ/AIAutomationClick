import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * 全部参数都可用环境变量覆盖，方便区分「手动登录用」和「后台跑用」两套配置。
 */
export const config = {
  baseUrl: process.env.BRAIN_BASE_URL ?? 'https://platform.worldquantbrain.com',

  /** 专用 Chrome 配置文件目录。登录态（Cookie）存在这里，脚本重启后仍然有效。 */
  userDataDir: process.env.BRAIN_PROFILE_DIR ?? join(homedir(), '.brain-agent', 'chrome-profile'),

  /** 登录态的独立备份（cookies + localStorage），不依赖 Chrome 自己刷盘。 */
  statePath: process.env.BRAIN_STATE ?? join(homedir(), '.brain-agent', 'state.json'),

  /** 失败截图、页面快照的落盘位置。 */
  artifactsDir: process.env.BRAIN_ARTIFACTS ?? join(process.cwd(), 'artifacts'),

  /** 已有一个带 --remote-debugging-port 的 Chrome 时，填 http://127.0.0.1:9222 直接接管。 */
  cdpEndpoint: process.env.BRAIN_CDP_ENDPOINT,

  /** 常驻模式的调试端口。`npm run brain -- open` 用它拉起窗口，其他命令自动附着。 */
  debugPort: Number(process.env.BRAIN_DEBUG_PORT ?? 9222),

  headless: process.env.BRAIN_HEADLESS === '1',

  /** 每步操作之间的减速，便于肉眼观察和规避风控。 */
  slowMo: Number(process.env.BRAIN_SLOWMO ?? 120),

  loginTimeoutMs: Number(process.env.BRAIN_LOGIN_TIMEOUT ?? 300_000),
};
