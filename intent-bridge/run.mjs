/**
 * Intent Bridge 命令行主入口
 *
 * 支持子命令：
 * - chat / (无参数)：进入连续中文预览控制台
 * - demo：运行固定回环离线演示
 * - setup：首次配置或可取消的重新配置（重配在覆盖前自动执行连接诊断）
 * - test / diagnose：对当前配置执行连接与返回格式诊断
 * - check：检查当前配置文件路径、模型、请求去向与超时设置
 * - preview "原话"：单次命令行意图解读预览
 * - prepare：重新生成当前机器专用的宿主接入片段（generated/）
 * - codex：Codex 项目级接入、状态检查、停用、重新启用与安全卸载向导
 */

import {chat} from './scripts/console.mjs';
import {mkdir, writeFile, readFile, rename} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline/promises';
import {configPath, readConfig, validate, interpret, defaultURL} from './scripts/core.mjs';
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
 * 展示当前已生效的配置摘要（含配置文件路径、模型与完整请求去向）。
 */
function printConfigSummary(cfg, label = '当前配置') {
  const url = validate(cfg);
  const target = formatEndpointTarget(url);
  console.log(
    `${label}：\n` +
    `  配置文件：${configPath}\n` +
    `  当前模型：${cfg.model}\n` +
    `  请求去向：${target}\n` +
    `  超时设置：${cfg.timeoutMs} ms\n` +
    `  远程接口：${cfg.allowRemote === true ? '允许（HTTPS）' : '仅限本机'}\n` +
    `  开启状态：${cfg.enabled !== false ? '已开启' : '已关闭'}`
  );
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
 * - 尚无配置文件时：保持简洁的两步交互（地址 -> 模型），不额外消耗聊天推理调用，写入新配置。
 * - 已有配置文件时：先展示当前模型与请求去向，支持任意步骤 /cancel 取消；
 *   选定新配置后先自动执行连接诊断，测试未通过则拒绝覆盖并完整保留旧配置，测试通过才原子替换保存。
 *
 * @param {(prompt: string) => Promise<string|null>} [input] - 来自控制台的交互问答函数
 * @returns {Promise<{changed: boolean, config?: object, diag?: object}>}
 */
async function setup(input) {
  const existing = await readExistingConfigState();
  const isReconfigure = existing.exists;
  const reconfigureFlag = !input && args.includes('--reconfigure');
  const positionalArgs = input ? [] : args.filter(a => a !== '--reconfigure');

  // 非交互命令行无参数且未指定 --reconfigure 时，默认保留旧配置并提示重配方式
  if (isReconfigure && !input && !positionalArgs.length && !reconfigureFlag && !process.stdin.isTTY) {
    if (existing.parsed) {
      try {
        printConfigSummary(existing.parsed, '检测到已有配置');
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
        printConfigSummary(existingValid, '检测到已有配置');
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

  if (!model) {
    // 使用异步迭代器按行缓冲读取，避免在管道输入与异步模型探测之间触发 readline 提前关闭。
    const rl = input ? null : createInterface({input: process.stdin, output: process.stdout, crlfDelay: Infinity, historySize: 0});
    const rlLines = rl ? rl[Symbol.asyncIterator]() : null;
    const readOwnLine = async prompt => {
      process.stdout.write(prompt);
      const next = await rlLines.next();
      return next.done ? null : next.value;
    };
    const askLine = async prompt => {
      const answer = input ? await input(prompt) : await readOwnLine(prompt);
      if (answer === null) throw Error(cancelMsg);
      const trimmed = String(answer).trim();
      if (trimmed === '/cancel' || trimmed === '/exit') throw Error(cancelMsg);
      return trimmed;
    };

    try {
      if (!isReconfigure) {
        console.log('需有正在运行的本机转译服务。没有本机模型时可输入 /cancel 返回手动模式。');
      }
      const endpointPrompt = isReconfigure
        ? `本机完整接口地址（直接回车沿用 ${currentEndpoint}，输入 /cancel 取消）\n> `
        : `本机完整接口地址（回车使用 ${defaultURL}）\n> `;
      const endpointInput = await askLine(endpointPrompt);
      endpoint = endpointInput || currentEndpoint;

      const probeUrl = validate({
        model: 'probe',
        endpoint,
        allowRemote: existingValid?.allowRemote === true,
        timeoutMs: 1000
      });
      const probeHeaders = process.env.INTENT_BRIDGE_KEY
        ? {Authorization: 'Bearer ' + process.env.INTENT_BRIDGE_KEY}
        : {};
      const probeTimeout = Math.min(Number.isInteger(existingValid?.timeoutMs) ? existingValid.timeoutMs : 1800, 1800);
      const {models} = await fetchAvailableModels(probeUrl, {headers: probeHeaders, timeoutMs: probeTimeout});
      if (models.length) {
        console.log('检测到可用模型列表：');
        models.forEach((m, i) => console.log('  ' + (i + 1) + '  ' + m));
      } else {
        console.log('未发现可选模型。请确认本机服务已经启动，或手动输入模型 ID。');
      }

      const modelPrompt = isReconfigure && currentModel
        ? `填写新的对话模型 ID 或输入上方序号（直接回车沿用 ${currentModel}，输入 /cancel 取消）\n> `
        : '填写已安装的对话模型 ID，或输入上方序号\n> ';
      const value = await askLine(modelPrompt);
      if (!value && isReconfigure && currentModel) {
        model = currentModel;
      } else {
        model = models[Number(value) - 1] || value;
      }
    } finally {
      rl?.close();
    }
  } else {
    endpoint = positionalArgs[1] || currentEndpoint;
  }

  const cfg = {
    enabled: true,
    endpoint,
    model,
    allowRemote: existingValid?.allowRemote === true,
    timeoutMs: Number.isInteger(existingValid?.timeoutMs) ? existingValid.timeoutMs : 8000,
    terms: existingValid?.terms && typeof existingValid.terms === 'object' ? existingValid.terms : {}
  };
  const targetUrl = validate(cfg);
  const target = formatEndpointTarget(targetUrl);

  // 已有配置重配时，覆盖写入前必须通过连接诊断测试；失败则严格保留旧配置不变
  if (isReconfigure) {
    console.log(`正在测试新配置连接（模型 ${cfg.model}，请求去向 ${target}）...`);
    const diag = await diagnoseConnection(cfg);
    if (!diag.ok) {
      console.log(formatDiagnosisReport(diag));
      throw Error('新配置连接测试未通过，已保留原有配置未做修改。');
    }
    await mkdir(dirname(configPath), {recursive: true, mode: 0o700});
    const tmpPath = `${configPath}.tmp.${process.pid}.${Date.now()}`;
    await writeFile(tmpPath, json(cfg), {mode: 0o600});
    await rename(tmpPath, configPath);
    console.log(`连接测试通过（耗时 ${diag.elapsedMs} ms），已更新配置：模型 ${cfg.model}，请求去向 ${diag.target}。`);
    return {changed: true, config: cfg, diag};
  }

  await mkdir(dirname(configPath), {recursive: true, mode: 0o700});
  await writeFile(configPath, json(cfg), {flag: 'wx', mode: 0o600});
  console.log(`已创建个人配置 ${configPath}（模型 ${cfg.model}，请求去向 ${target}）。`);
  return {changed: true, config: cfg};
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
 * 输出当前生效的配置详情并提示诊断与重配命令。
 */
async function runCheck() {
  const cfg = await readConfig();
  printConfigSummary(cfg, '本机配置检查');
  console.log('提示：可运行 node run.mjs test 测试当前连接，或运行 node run.mjs setup 重新配置。');
}

// 启动时优先校验 Node.js 版本（要求 >= 22）
const nodeCheck = checkNodeVersion();
const codexHandler = (codexArgs, askFn) => runCodexCommand(codexArgs, {pluginRoot: root, prepare, askFn});
if (!nodeCheck.ok) {
  console.error(nodeCheck.message);
  process.exitCode = 1;
} else {
  try {
    switch (action) {
      case 'demo':
        await (await import('./scripts/demo.mjs')).demo();
        if (process.stdin.isTTY && process.stdout.isTTY) await chat({setup, prepare, info, codex: codexHandler, offline: true});
        break;
      case undefined:
      case 'chat':
        await chat({setup, prepare, info, codex: codexHandler});
        break;
      case 'prepare':
        await prepare();
        break;
      case 'setup': {
        const res = await setup();
        if (res?.changed) await prepare();
        break;
      }
      case 'preview':
        if (args.length) await preview();
        else await chat({setup, prepare, info, codex: codexHandler});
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
          'node run.mjs setup                 首次配置或可取消的重新配置（含连接测试）\n' +
          'node run.mjs test                  诊断当前模型连接与返回格式（同 diagnose）\n' +
          'node run.mjs check                 检查本机配置、模型与请求去向\n' +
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
