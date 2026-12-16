/**
 * Intent Bridge 命令行主入口
 *
 * 支持子命令：
 * - chat / (无参数)：进入连续中文预览控制台
 * - demo：运行固定回环离线演示
 * - setup：首次配置或可取消的重新配置（支持本机与远程 HTTPS 安全配置，重配或远程配置在保存前自动执行连接诊断）
 * - key [--clear|--status]：安全管理本机 0600 远程密钥文件（~/.intent-bridge/api.key，绝不回显明文）
 * - test / diagnose：对当前配置执行连接与返回格式诊断
 * - check：检查当前配置文件路径、模型、请求去向、远程开关、开启状态与密钥来源状态
 * - preview "原话"：单次命令行意图解读预览
 * - prepare：重新生成当前机器专用的宿主接入片段（generated/）
 * - codex：Codex 项目级接入、状态检查、停用、重新启用与安全卸载向导
 */

import {chat} from './scripts/console.mjs';
import {mkdir, writeFile, readFile, rename, chmod, unlink} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline/promises';
import {Writable} from 'node:stream';
import {
  configPath,
  keyPath,
  readConfig,
  validate,
  interpret,
  defaultURL,
  isLocalEndpoint,
  resolveApiKey,
  getApiKeySource
} from './scripts/core.mjs';
import {runCodexCommand} from './scripts/codex.mjs';
import {
  checkNodeVersion,
  formatEndpointTarget,
  fetchAvailableModels,
  diagnoseConnection,
  formatDiagnosisReport
} from './scripts/diagnostics.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const json = x => JSON.stringify(x, null, 2) + '\n';
const [, , action, ...args] = process.argv;

/** 统一的状态码中文提示字典 */
const info = {
  config: '请先执行 node run.mjs setup，或检查配置文件。',
  invalid: '模型返回的数据无法解析，需要支持 Chat Completions 且能输出 JSON 的文本模型。',
  skipped: '快捷回复、原样输入、疑似凭据或输入过长，跳过本轮。',
  unchanged: '原话已明确或模型未给出有效增补，原话直通。',
  rejected: '候选解读未通过语义校验，已丢弃；原话不受影响。',
  disabled: '转译已关闭。',
  timeout: '转译超时。模型可能正在冷启动加载，可预热模型或适当调高 timeoutMs。',
  unavailable: '无法连接转译模型，请检查本机服务是否已启动以及地址、端口和证书配置。',
  model_not_found: '指定的模型不存在或未安装，请检查模型 ID 或重新配置。'
};

/**
 * 确保私人配置目录存在并收紧为仅当前用户可读写访问（0700）。
 */
async function ensurePrivateDir(dirPath) {
  await mkdir(dirPath, {recursive: true, mode: 0o700});
  await chmod(dirPath, 0o700).catch(() => {});
}

/**
 * 以 0600 权限原子写入敏感配置文件（config.json / api.key），防止中途损坏或权限过宽。
 */
async function writePrivateFileAtomic(targetPath, content) {
  await ensurePrivateDir(dirname(targetPath));
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}`;
  await writeFile(tmpPath, content, {mode: 0o600});
  await chmod(tmpPath, 0o600).catch(() => {});
  await rename(tmpPath, targetPath);
  await chmod(targetPath, 0o600).catch(() => {});
}

/** 疑似多行命令粘贴串行时的常见命令行起始词（独立词或紧跟空白/分隔符，避免误伤十六进制等合法密钥前缀） */
const SUSPICIOUS_KEY_CMD_RE =
  /^(?:node|npm|npx|pnpm|yarn|cd|ls|dir|pwd|cat|echo|export|set|unset|curl|wget|git|bash|sh|zsh|cmd|powershell|pwsh|python|python3|pip|sudo|chmod|chown|rm|mv|cp|mkdir|cls|clear)(?:$|\s|[;&|./\\])/i;

/** 误粘贴命令行文本时的统一中文提示 */
const KEY_PASTE_GUARD_MESSAGE =
  '检测到输入包含空格或命令行文本，疑似多行命令粘贴串行。请单独运行 node run.mjs key，出现 > 后再粘贴纯密钥';

/**
 * 校验待保存的远程接口密钥，防止用户在终端一次性粘贴多行命令时将后续命令行误保存为 api.key。
 * 当待保存密钥包含任意空白字符（空格、制表符、换行）、命令连接符（&& / ; / ||）或常见命令词前缀时拒绝写入。
 */
function validateApiKeyInput(secret) {
  const raw = String(secret ?? '');
  if (!raw.trim()) throw Error('密钥不能为空。');
  if (/\s|&&|;|\|\|/u.test(raw) || SUSPICIOUS_KEY_CMD_RE.test(raw)) {
    throw Error(KEY_PASTE_GUARD_MESSAGE);
  }
  return raw;
}

/**
 * 将远程接口密钥以 0600 权限安全写入本机 keyPath（绝不写入 config.json，绝不打印明文）。
 */
async function saveApiKeyFile(secret) {
  const cleaned = validateApiKeyInput(secret);
  await writePrivateFileAtomic(keyPath, cleaned + '\n');
}

/**
 * 删除本机保存的 api.key 文件。文件已存在并删除返回 true，原本不存在返回 false。
 */
async function clearApiKeyFile() {
  try {
    await unlink(keyPath);
    return true;
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
}

/**
 * 创建支持 TTY 静音回显的单次命令行问答器（仅在未传入控制台回调时使用）。
 */
function createPromptReader() {
  let muteOutput = false;
  const controlledOutput = new Writable({
    write(chunk, encoding, callback) {
      if (!muteOutput) process.stdout.write(chunk, encoding);
      callback();
    }
  });
  const rl = createInterface({input: process.stdin, output: controlledOutput, crlfDelay: Infinity, historySize: 0});
  const rlLines = rl[Symbol.asyncIterator]();
  const readLine = async (prompt, {secret = false} = {}) => {
    process.stdout.write(prompt);
    const shouldMute = Boolean(secret && process.stdin.isTTY && process.stdout.isTTY);
    if (shouldMute) muteOutput = true;
    try {
      const next = await rlLines.next();
      if (shouldMute) process.stdout.write('\n');
      return next.done ? null : next.value;
    } finally {
      muteOutput = false;
    }
  };
  return {readLine, close: () => rl.close()};
}

/**
 * 展示当前已生效的配置摘要（含配置文件路径、模型、完整请求去向、远程开关与密钥来源状态，绝不打印密钥值）。
 */
function printConfigSummary(cfg, label = '当前配置', keySource = null) {
  const url = validate(cfg);
  const target = formatEndpointTarget(url);
  const lines = [
    `${label}：`,
    `  配置文件：${configPath}`,
    `  当前模型：${cfg.model}`,
    `  请求去向：${target}`,
    `  超时设置：${cfg.timeoutMs} ms`,
    `  远程接口：${cfg.allowRemote === true ? '允许（HTTPS，allowRemote: true）' : '仅限本机（allowRemote: false）'}`,
    `  开启状态：${cfg.enabled !== false ? '已开启' : '已关闭'}`
  ];
  if (keySource) lines.push(`  密钥来源：${keySource}`);
  console.log(lines.join('\n'));
}

/**
 * 读取已有配置文件内容；若不存在返回 exists: false，若存在但 JSON 损坏则保留原文供安全重配。
 */
async function readExistingConfigState() {
  try {
    const raw = await readFile(configPath, 'utf8');
    let parsed = null;
    try {
      parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
    } catch {
      parsed = null;
    }
    return {exists: true, raw, parsed};
  } catch (e) {
    if (e.code === 'ENOENT') return {exists: false, raw: null, parsed: null};
    throw e;
  }
}

/**
 * 首次配置或可取消的重新配置：
 * - 本机地址（127.0.0.1 / localhost / [::1]）：
 *   - 首次配置保持简洁两步交互（地址 -> 模型），allowRemote=false，不额外追加提问或聊天推理调用。
 *   - 已有配置重配时，先展示当前配置并在覆盖前执行连接诊断，取消或测试失败完整保留旧配置与旧密钥。
 * - 远程 HTTPS 地址：
 *   - 严格拒绝非本机 HTTP 明文地址或带凭据/查询串的地址。
 *   - 交互模式下明确提示数据外发风险并需显式确认开启 allowRemote: true；若未设置 INTENT_BRIDGE_KEY，
 *     可顺带输入可选密钥（内存用于探测和连接测试，仅在连接测试通过并保存配置时以 0600 写入 api.key）。
 *   - 命令行非交互模式支持 `node run.mjs setup <model> <https-endpoint> --allow-remote`。
 *
 * @param {(prompt: string, options?: {secret?: boolean}) => Promise<string|null>} [input] - 来自控制台的交互问答函数
 * @returns {Promise<{changed: boolean, config?: object, diag?: object}>}
 */
async function setup(input) {
  const existing = await readExistingConfigState();
  const isReconfigure = existing.exists;
  const reconfigureFlag = !input && args.includes('--reconfigure');
  const allowRemoteFlag = !input && args.includes('--allow-remote');
  const positionalArgs = input ? [] : args.filter(a => a !== '--reconfigure' && a !== '--allow-remote');
  const currentKeySource = await getApiKeySource();

  // 非交互命令行无参数且未指定 --reconfigure 时，默认保留旧配置并提示重配方式
  if (isReconfigure && !input && !positionalArgs.length && !reconfigureFlag && !process.stdin.isTTY) {
    if (existing.parsed) {
      try {
        printConfigSummary(existing.parsed, '检测到已有配置', currentKeySource);
      } catch {
        console.log('检测到已有配置文件（当前内容存在校验异常）：', configPath);
      }
    }
    console.log('保留已有配置。如需重新配置，请在交互终端运行 node run.mjs setup、运行 node run.mjs setup --reconfigure，或在控制台输入 /setup。');
    return {changed: false};
  }

  let existingValid = null;
  if (isReconfigure) {
    if (existing.parsed) {
      try {
        validate(existing.parsed);
        existingValid = existing.parsed;
        printConfigSummary(existingValid, '检测到已有配置', currentKeySource);
      } catch {
        console.log('检测到已有配置文件（当前配置存在格式或字段异常）：', configPath);
      }
    } else {
      console.log('检测到已有配置文件（当前 JSON 无法解析）：', configPath);
    }
    console.log('进入重新配置模式：任意步骤输入 /cancel 可取消并保留原有配置；新配置须通过连接诊断测试后才会覆盖保存。');
  }

  const currentEndpoint = existingValid?.endpoint || defaultURL;
  const currentModel = existingValid?.model || '';
  const cancelMsg = isReconfigure ? '已取消设置，已保留原有配置。' : '已取消设置。';

  let endpoint = currentEndpoint;
  let model = positionalArgs[0];
  let allowRemote = false;
  let pendingApiKey = null;

  /** 解析并校验接口地址基本格式与远程 HTTPS 安全边界 */
  const parseAndClassifyEndpoint = rawEndpoint => {
    let url;
    try {
      url = new URL(rawEndpoint);
    } catch {
      throw Error('接口地址格式无效，请填写完整的 http(s)://.../v1/chat/completions 地址。');
    }
    const local = isLocalEndpoint(url);
    if (!local) {
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
        throw Error('远程服务必须使用 HTTPS 地址，且禁止携带凭据、查询参数或片段（严禁非本机 HTTP 明文地址）。');
      }
    }
    return {url, local};
  };

  if (!model) {
    // 使用异步迭代器按行缓冲读取，避免在管道输入与异步模型探测之间触发 readline 提前关闭。
    const reader = input ? null : createPromptReader();
    const askLine = async (prompt, opts = {}) => {
      const answer = input ? await input(prompt, opts) : await reader.readLine(prompt, opts);
      if (answer === null) throw Error(cancelMsg);
      const trimmed = String(answer).trim();
      if (trimmed === '/cancel' || trimmed === '/exit') throw Error(cancelMsg);
      return trimmed;
    };

    try {
      if (!isReconfigure) {
        console.log('需有正在运行的本机转译服务，或准备好的远程 HTTPS OpenAI 兼容接口。暂不配置时可输入 /cancel 返回手动模式。');
      }
      const endpointPrompt = isReconfigure
        ? `完整接口地址（本机或远程 HTTPS；直接回车沿用 ${currentEndpoint}，输入 /cancel 取消）\n> `
        : `完整接口地址（本机或远程 HTTPS；回车使用 ${defaultURL}）\n> `;
      const endpointInput = await askLine(endpointPrompt);
      endpoint = endpointInput || currentEndpoint;

      const {local} = parseAndClassifyEndpoint(endpoint);
      if (local) {
        // 本机地址保持原有两步交互流程，不追加额外提问
        allowRemote = false;
      } else {
        console.log('安全提示：该地址为远程 HTTPS 服务，开启后本轮原话与命中术语将发送至该远程接口。');
        const confirmRemote = await askLine('确认开启远程 HTTPS 接口（allowRemote: true）吗？输入 y/yes 确认，输入 n 或 /cancel 取消\n> ');
        if (!/^(?:y|yes)$/i.test(confirmRemote)) {
          throw Error(cancelMsg);
        }
        allowRemote = true;

        if (!process.env.INTENT_BRIDGE_KEY?.trim()) {
          const rawKeyInput = input
            ? await input(
                `远程接口密钥（可选，直接回车跳过或保留已有本机密钥；密钥仅以 0600 权限保存在 ${keyPath}，不会写入 config.json，输入 /cancel 取消）\n> `,
                {secret: true}
              )
            : await reader.readLine(
                `远程接口密钥（可选，直接回车跳过或保留已有本机密钥；密钥仅以 0600 权限保存在 ${keyPath}，不会写入 config.json，输入 /cancel 取消）\n> `,
                {secret: true}
              );
          if (rawKeyInput === null) throw Error(cancelMsg);
          const trimmedKey = String(rawKeyInput).trim();
          if (trimmedKey === '/cancel' || trimmedKey === '/exit') throw Error(cancelMsg);
          if (trimmedKey) pendingApiKey = validateApiKeyInput(rawKeyInput);
        }
      }

      const probeUrl = validate({
        model: 'probe',
        endpoint,
        allowRemote,
        timeoutMs: 1000
      });
      const effectiveProbeKey = pendingApiKey ?? await resolveApiKey();
      const probeTimeout = Math.min(Number.isInteger(existingValid?.timeoutMs) ? existingValid.timeoutMs : 1800, 1800);
      const {models} = await fetchAvailableModels(probeUrl, {apiKey: effectiveProbeKey, timeoutMs: probeTimeout});
      if (models.length) {
        console.log('检测到可用模型列表：');
        models.forEach((m, i) => console.log('  ' + (i + 1) + '  ' + m));
      } else {
        console.log('未发现可选模型。请确认服务已经启动或密钥有效，或直接手动输入模型 ID。');
      }

      const modelPrompt = isReconfigure && currentModel
        ? `填写新的对话模型 ID 或输入上方序号（直接回车沿用 ${currentModel}，输入 /cancel 取消）\n> `
        : '填写可用的对话模型 ID，或输入上方序号\n> ';
      const value = await askLine(modelPrompt);
      if (!value && isReconfigure && currentModel) {
        model = currentModel;
      } else {
        model = models[Number(value) - 1] || value;
      }
    } finally {
      reader?.close();
    }
  } else {
    endpoint = positionalArgs[1] || currentEndpoint;
    const {local} = parseAndClassifyEndpoint(endpoint);
    if (local) {
      allowRemote = false;
    } else if (allowRemoteFlag || (!positionalArgs[1] && existingValid?.allowRemote === true)) {
      allowRemote = true;
    } else {
      throw Error('默认限本机地址。命令行配置远程 HTTPS 接口须显式追加 --allow-remote。');
    }
  }

  const cfg = {
    enabled: true,
    endpoint,
    model,
    allowRemote,
    timeoutMs: Number.isInteger(existingValid?.timeoutMs) ? existingValid.timeoutMs : 8000,
    terms: existingValid?.terms && typeof existingValid.terms === 'object' ? existingValid.terms : {}
  };
  const targetUrl = validate(cfg);
  const target = formatEndpointTarget(targetUrl);

  // 已有配置重配，或首次配置远程 HTTPS 接口时，写入前必须通过连接诊断测试；失败则严格保留旧配置与旧密钥
  const needDiagnose = isReconfigure || cfg.allowRemote === true;
  if (needDiagnose) {
    const effectiveKey = pendingApiKey ?? await resolveApiKey();
    console.log(`正在测试新配置连接（模型 ${cfg.model}，请求去向 ${target}）...`);
    const diag = await diagnoseConnection(cfg, {apiKey: effectiveKey});
    if (!diag.ok) {
      console.log(formatDiagnosisReport(diag));
      throw Error(
        isReconfigure
          ? '新配置连接测试未通过，已保留原有配置未做修改。'
          : '远程接口连接测试未通过，未写入配置与密钥文件。'
      );
    }
    await writePrivateFileAtomic(configPath, json(cfg));
    if (pendingApiKey) {
      await saveApiKeyFile(pendingApiKey);
      console.log(`远程接口密钥已保存至 ${keyPath} (权限 0600)`);
    }
    console.log(
      `连接测试通过（耗时 ${diag.elapsedMs} ms），已${isReconfigure ? '更新' : '保存'}配置：模型 ${cfg.model}，请求去向 ${diag.target}。`
    );
    return {changed: true, config: cfg, diag};
  }

  await ensurePrivateDir(dirname(configPath));
  await writeFile(configPath, json(cfg), {flag: 'wx', mode: 0o600});
  await chmod(configPath, 0o600).catch(() => {});
  console.log(`已创建个人配置 ${configPath}（模型 ${cfg.model}，请求去向 ${target}）。`);
  return {changed: true, config: cfg};
}

/**
 * 独立远程密钥管理命令（node run.mjs key [--clear|--status] 或控制台 /key）：
 * 仅以 0600 权限在 ~/.intent-bridge/api.key 中保存或清除密钥，绝不回显或打印密钥明文。
 */
async function manageKey(keyArgs = [], input) {
  const clearMode = keyArgs.includes('--clear') || keyArgs.includes('clear');
  const statusMode = keyArgs.includes('--status') || keyArgs.includes('status');
  const envActive = Boolean(process.env.INTENT_BRIDGE_KEY?.trim());

  if (clearMode) {
    const removed = await clearApiKeyFile();
    if (removed) {
      console.log(`已删除本机密钥文件 ${keyPath}。`);
    } else {
      console.log(`本机未保存密钥文件（${keyPath} 不存在），无需清除。`);
    }
    if (envActive) {
      console.log('提示：当前环境变量 INTENT_BRIDGE_KEY 仍然存在且优先级高于本机文件；如需彻底停用请同时取消该环境变量。');
    }
    return;
  }

  const currentSource = await getApiKeySource();
  if (statusMode) {
    console.log(`当前密钥来源：${currentSource}`);
    console.log(`本机密钥文件：${keyPath}`);
    return;
  }

  console.log(`当前密钥来源：${currentSource}`);
  const reader = input ? null : createPromptReader();
  try {
    const prompt = `请输入远程接口密钥（直接回车保留现状，输入 /cancel 取消；将以 0600 权限保存在 ${keyPath}）\n> `;
    const rawAnswer = input ? await input(prompt, {secret: true}) : await reader.readLine(prompt, {secret: true});
    if (rawAnswer === null) {
      console.log('已取消密钥设置，未做修改。');
      return;
    }
    const trimmed = String(rawAnswer).trim();
    if (trimmed === '/cancel' || trimmed === '/exit') {
      console.log('已取消密钥设置，未做修改。');
      return;
    }
    if (!trimmed) {
      console.log('未输入新密钥，保留当前密钥状态。');
      return;
    }
    // 传入原始读取内容校验，防止首尾空格、制表符、命令行串行或命令连接符被静默写入 api.key
    await saveApiKeyFile(rawAnswer);
    console.log(`已保存至 ${keyPath} (权限 0600)`);
    if (envActive) {
      console.log('提示：当前环境同时存在 INTENT_BRIDGE_KEY 环境变量，运行时将优先使用环境变量。');
    }
  } finally {
    reader?.close();
  }
}

/**
 * 生成当前机器专用的各宿主接入配置片段（写入 generated/，不修改任何宿主现有配置）。
 */
async function prepare() {
  const target = join(root, 'generated');
  const scriptPath = s => join(root, 'scripts', s + '.mjs').replaceAll('\\', '/');
  const node = process.execPath.replaceAll('\\', '/');
  // 跨不同 shell 的配置保守处理，避免路径中的变量被命令解释器二次展开。
  for (const file of [node, scriptPath('hook')]) {
    if (/["$!%\x60\r\n]/.test(file)) throw Error('请将程序放到不含引号、变量符号或换行的路径。');
  }
  await mkdir(target, {recursive: true});
  for (const host of ['codex', 'claude', 'gemini']) {
    const event = host === 'gemini' ? 'BeforeAgent' : 'UserPromptSubmit';
    const cmd = {type: 'command', command: '"' + node + '" "' + scriptPath('hook') + '" ' + host, timeout: host === 'gemini' ? 30000 : 30};
    await writeFile(join(target, host + '.json'), json({hooks: {[event]: [{hooks: [cmd]}]}}));
  }
  await writeFile(join(target, 'dsh.yml'), '- insert:\n    - id: intent-bridge\n      name: ' + JSON.stringify(scriptPath('dsh')) + '\n');
  console.log('已生成接入片段，未改动任何宿主配置。目录为', target);
}

/**
 * 命令行单次意图预览，不提交给主执行助手。
 */
async function preview() {
  const raw = args.join(' ') || '帮我看看通行证后半段太肝的问题，免费档别动，先别改表。';
  const {status, note} = await interpret(raw);
  console.log('用户原话\n' + raw + '\n');
  if (note) {
    const fields = JSON.parse(note.split('\n')[1]);
    console.log('AI 的理解\n' + fields.可能的意图);
    if (fields.原文限制) console.log('保留原话  ' + fields.原文限制.join('、'));
    if (fields.待核对) console.log('有待确认  ' + fields.待核对);
  } else {
    console.log(info[status] || '转译服务返回 ' + status);
    if (!['unchanged', 'rejected', 'skipped', 'disabled'].includes(status)) process.exitCode = 1;
  }
  console.log('\n预览结束。未提交给执行助手。');
}

/**
 * 诊断当前配置对应的模型连接与 JSON 返回格式。
 */
async function runDiagnose() {
  const cfg = await readConfig();
  const url = validate(cfg);
  const target = formatEndpointTarget(url);
  console.log(`正在诊断模型连接（模型 ${cfg.model}，请求去向 ${target}）...`);
  const diag = await diagnoseConnection(cfg);
  console.log(formatDiagnosisReport(diag));
  if (!diag.ok) process.exitCode = 1;
}

/**
 * 输出当前生效的配置详情、远程状态与密钥来源状态（绝不打印密钥值），并提示诊断与重配命令。
 */
async function runCheck() {
  const cfg = await readConfig();
  const keySource = await getApiKeySource();
  printConfigSummary(cfg, '本机配置检查', keySource);
  console.log('提示：可运行 node run.mjs test 测试当前连接，node run.mjs key 管理本机密钥，或 node run.mjs setup 重新配置。');
}

// 启动时优先校验 Node.js 版本（要求 >= 22）
const nodeCheck = checkNodeVersion();
const codexHandler = (codexArgs, askFn) => runCodexCommand(codexArgs, {pluginRoot: root, prepare, askFn});
const keyHandler = (keyArgs, askFn) => manageKey(keyArgs, askFn);
if (!nodeCheck.ok) {
  console.error(nodeCheck.message);
  process.exitCode = 1;
} else {
  try {
    switch (action) {
      case 'demo':
        await (await import('./scripts/demo.mjs')).demo();
        if (process.stdin.isTTY && process.stdout.isTTY) await chat({setup, prepare, info, codex: codexHandler, key: keyHandler, offline: true});
        break;
      case undefined:
      case 'chat':
        await chat({setup, prepare, info, codex: codexHandler, key: keyHandler});
        break;
      case 'prepare':
        await prepare();
        break;
      case 'setup': {
        const res = await setup();
        if (res?.changed) await prepare();
        break;
      }
      case 'key':
        await manageKey(args);
        break;
      case 'preview':
        if (args.length) await preview();
        else await chat({setup, prepare, info, codex: codexHandler, key: keyHandler});
        break;
      case 'check':
        await runCheck();
        break;
      case 'test':
      case 'diagnose':
        await runDiagnose();
        break;
      case 'codex':
        await codexHandler(args);
        break;
      default:
        console.log(
          'node run.mjs chat                  连续中文输入预览（支持多行粘贴）\n' +
          'node run.mjs demo                  固定离线演示\n' +
          'node run.mjs setup [模型 地址] [--allow-remote] [--reconfigure]\n' +
          '                                   首次配置或可取消的重新配置（支持本机与远程 HTTPS，含连接测试）\n' +
          'node run.mjs key [--clear|--status]\n' +
          '                                   安全设置、查看或清除本机 0600 远程密钥（~/.intent-bridge/api.key）\n' +
          'node run.mjs test                  诊断当前模型连接与返回格式（同 diagnose）\n' +
          'node run.mjs check                 检查本机配置、模型、请求去向与密钥来源状态\n' +
          'node run.mjs preview "用户原话"    单次预览意图解读\n' +
          'node run.mjs prepare               重新生成本机宿主接入片段\n' +
          'node run.mjs codex [status|install|disable|enable|uninstall] [--project <目录>] [--dry-run] [--yes]\n' +
          '                                   Codex 项目级接入、差异预览、备份、停用与卸载向导\n' +
          'node --test                        运行离线自动化测试'
        );
    }
  } catch (e) {
    console.error(e.code === 'ENOENT' ? info.config : e.message);
    process.exitCode = 1;
  }
}
