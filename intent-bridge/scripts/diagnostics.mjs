/**
 * Intent Bridge 运行环境检查与模型连接诊断模块
 *
 * 职责划分：
 * 1. Node.js 版本校验（checkNodeVersion），统一约束 >= 22 并输出清晰中文升级指引
 * 2. 请求目标地址格式化（formatEndpointTarget）与可用模型列表探测（fetchAvailableModels）
 * 3. 模型接口连接诊断（diagnoseConnection），精确区分：
 *    - ok（连接正常，返回耗时、当前模型与实际请求去向）
 *    - unavailable（无服务/连接被拒绝/网络不可达/重定向被拦截）
 *    - model_not_found（模型未安装或 ID 不存在，附带可用模型列表）
 *    - timeout（请求超过 timeoutMs）
 *    - invalid（HTTP 200 但返回非约定 JSON 结构）
 *    - config / auth / http_error（配置无效、鉴权失败或其他 HTTP 错误）
 * 4. 面向控制台与命令行的中文诊断报告渲染（formatDiagnosisReport）
 */

import {validate, resolveApiKey} from './core.mjs';

/** 支持的最低 Node.js 主版本号 */
export const MIN_NODE_MAJOR = 22;

/** 诊断探针系统指令：要求返回与插件核心一致的 JSON 对象格式 */
const PROBE_INSTRUCTION =
  '你是负责理解用户意图的编辑。只返回一个 JSON 对象 {"intent":"一句话转述","constraints":[],"question":""}，不要输出额外解释或 Markdown。';

/** 诊断探针示例原话（仅用于检测接口连通性与 JSON 返回能力） */
const PROBE_RAW = '帮我看看这份配置有没有问题，先别改。';

/** 识别模型不存在类错误响应体的正则 */
const MODEL_NOT_FOUND_RE =
  /model\s*['"`「『]?[^'"`」』\n]{0,120}['"`」』]?\s*(?:not\s*found|does\s*not\s*exist|is\s*not\s*available|unknown)|(?:unknown|invalid|missing|no\s*such)\s+model|model_not_found|模型不存在|未找到模型|找不到模型/i;

/**
 * 校验当前或指定 Node.js 版本是否满足最低主版本要求（默认 >= 22）。
 *
 * @param {string} [versionString=process.versions.node] - Node.js 版本号字符串（如 '22.0.0'、'v24.22.3'）
 * @param {number} [minMajor=MIN_NODE_MAJOR] - 最低要求主版本号
 * @returns {{ok: boolean, version: string, major: number|null, minMajor: number, message: string}}
 */
export function checkNodeVersion(versionString = process.versions.node, minMajor = MIN_NODE_MAJOR) {
  const raw = typeof versionString === 'string' ? versionString.trim() : '';
  const match = raw.match(/^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/i);
  if (!match) {
    return {
      ok: false,
      version: raw || '未知版本',
      major: null,
      minMajor,
      message:
        `[环境检查失败] 无法识别当前 Node.js 版本（检测值：${raw || '空'}）。\n` +
        `处理方法：请安装 Node.js ${minMajor} 或更高版本（推荐从 https://nodejs.org/ 下载 LTS 版本），安装完成后重新启动。`
    };
  }
  const major = Number.parseInt(match[1], 10);
  const normalized = raw.replace(/^v/i, '');
  if (major < minMajor) {
    return {
      ok: false,
      version: normalized,
      major,
      minMajor,
      message:
        `[环境检查失败] 当前 Node.js 版本为 v${normalized}，低于要求的 v${minMajor}.0.0。\n` +
        `处理方法：请前往 https://nodejs.org/ 升级至 Node.js ${minMajor} 或更高版本，升级完成后重新运行。`
    };
  }
  return {
    ok: true,
    version: normalized,
    major,
    minMajor,
    message: `Node.js 版本检查通过（当前 v${normalized}，满足 >= ${minMajor} 要求）。`
  };
}

/**
 * 将 URL 对象或地址字符串格式化为不含凭据与查询串的请求去向（<origin><pathname>）。
 *
 * @param {URL|string} urlOrEndpoint - 接口 URL 对象或地址字符串
 * @returns {string}
 */
export function formatEndpointTarget(urlOrEndpoint) {
  if (!urlOrEndpoint) return '';
  try {
    const url = urlOrEndpoint instanceof URL ? urlOrEndpoint : new URL(String(urlOrEndpoint));
    return `${url.origin}${url.pathname}`;
  } catch {
    return String(urlOrEndpoint);
  }
}

/**
 * 尝试向同域 OpenAI 兼容的 /models 接口获取可用模型列表。
 * 失败时静默返回空列表，不影响主诊断流程。
 *
 * @param {URL} endpointUrl - 已通过 validate 校验的 Chat Completions URL
 * @param {{timeoutMs?: number, headers?: Record<string, string>, signal?: AbortSignal}} [options]
 * @returns {Promise<{ok: boolean, models: string[], statusCode?: number}>}
 */
export async function fetchAvailableModels(endpointUrl, options = {}) {
  if (!endpointUrl?.pathname?.endsWith('/chat/completions')) {
    return {ok: false, models: []};
  }
  const modelsUrl = new URL(endpointUrl.href);
  modelsUrl.pathname = modelsUrl.pathname.replace(/chat\/completions$/, 'models');
  const headers = {};
  if (options.headers?.Authorization) {
    headers.Authorization = options.headers.Authorization;
  } else {
    const apiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : await resolveApiKey();
    if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
  }
  const timeoutMs = Math.min(Number(options.timeoutMs) || 1800, 1800);
  const clock = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, clock]) : clock;
  try {
    const reply = await fetch(modelsUrl, {redirect: 'error', signal, headers});
    if (!reply.ok) {
      await reply.body?.cancel();
      return {ok: false, models: [], statusCode: reply.status};
    }
    const list = await reply.json();
    const rawItems = Array.isArray(list?.data) ? list.data : [];
    const models = rawItems
      .map(x => x?.id)
      .filter(x => typeof x === 'string' && x.trim() && !/[\u0000-\u001f]/.test(x))
      .slice(0, 25);
    return {ok: true, models, statusCode: reply.status};
  } catch {
    return {ok: false, models: []};
  }
}

/**
 * 读取响应体文本（限制最大字节数，防止异常大响应拖垮进程）。
 */
async function readBoundedText(response, maxBytes = 131072) {
  if (!response.body) return {ok: true, text: ''};
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxBytes) {
      await response.body.cancel?.();
      return {ok: false, text: ''};
    }
    chunks.push(chunk);
  }
  return {ok: true, text: Buffer.concat(chunks).toString('utf8')};
}

/**
 * 对指定配置执行一次独立的端到端连接与格式诊断。
 *
 * @param {object} cfg - Intent Bridge 配置对象（包含 model、endpoint、timeoutMs 等）
 * @param {{signal?: AbortSignal}} [options] - 可选取消信号
 * @returns {Promise<{
 *   ok: boolean,
 *   category: 'ok'|'unavailable'|'model_not_found'|'timeout'|'invalid'|'config'|'auth'|'http_error',
 *   status: string,
 *   model: string,
 *   target: string,
 *   elapsedMs: number,
 *   message: string,
 *   suggestion: string,
 *   availableModels?: string[],
 *   httpStatus?: number
 * }>}
 */
export async function diagnoseConnection(cfg, options = {}) {
  const startedAt = Date.now();
  const model = typeof cfg?.model === 'string' ? cfg.model.trim() : '';

  let endpoint;
  try {
    endpoint = validate(cfg);
  } catch (e) {
    return {
      ok: false,
      category: 'config',
      status: 'config',
      model,
      target: formatEndpointTarget(cfg?.endpoint),
      elapsedMs: Date.now() - startedAt,
      message: `配置校验未通过：${e.message}`,
      suggestion: '请检查模型 ID、接口地址、远程开关（allowRemote）以及 timeoutMs（100～25000）设置。'
    };
  }

  const target = formatEndpointTarget(endpoint);
  const headers = {'Content-Type': 'application/json'};
  const apiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : await resolveApiKey();
  if (apiKey) {
    headers.Authorization = 'Bearer ' + apiKey;
  }

  const clock = AbortSignal.timeout(cfg.timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, clock]) : clock;

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers,
      body: JSON.stringify({
        model: cfg.model,
        stream: false,
        messages: [
          {role: 'system', content: PROBE_INSTRUCTION},
          {role: 'user', content: JSON.stringify({原话: PROBE_RAW, 术语: {}})}
        ]
      })
    });

    const elapsedMs = Date.now() - startedAt;

    if (!response.ok) {
      const errBody = await readBoundedText(response, 32768);
      const errText = errBody.ok ? errBody.text : '';
      const mentionsMissingModel = MODEL_NOT_FOUND_RE.test(errText);

      // 遇到 404 / 400 / 422 或错误体提及模型时，结合 /v1/models 进一步确认是否为模型不存在
      let availableModels = [];
      let modelsEndpointOk = false;
      if (mentionsMissingModel || [400, 404, 422].includes(response.status)) {
        const probe = await fetchAvailableModels(endpoint, {headers, timeoutMs: cfg.timeoutMs, signal: options.signal});
        modelsEndpointOk = probe.ok;
        availableModels = probe.models;
      }

      const modelInList =
        availableModels.includes(cfg.model) || availableModels.includes(`${cfg.model}:latest`);

      if (mentionsMissingModel || (response.status === 404 && modelsEndpointOk && !modelInList)) {
        const listHint = availableModels.length
          ? `当前服务可用模型：${availableModels.join('、')}。`
          : '请先在本机模型服务中拉取或加载对应对话模型（如 ollama list 查看已安装模型）。';
        return {
          ok: false,
          category: 'model_not_found',
          status: 'model_not_found',
          model: cfg.model,
          target,
          elapsedMs,
          httpStatus: response.status,
          availableModels,
          message: `模型「${cfg.model}」不存在或未安装（HTTP ${response.status}）。`,
          suggestion: `请核对模型 ID 拼写或更换已安装的对话模型。${listHint}`
        };
      }

      if (response.status === 401 || response.status === 403) {
        return {
          ok: false,
          category: 'auth',
          status: `HTTP ${response.status}`,
          model: cfg.model,
          target,
          elapsedMs,
          httpStatus: response.status,
          message: `接口鉴权失败（HTTP ${response.status}），请求去向：${target}。`,
          suggestion: '如目标服务需要密钥，请设置环境变量 INTENT_BRIDGE_KEY，或运行 node run.mjs key 安全保存本机密钥（~/.intent-bridge/api.key）后重试。'
        };
      }

      return {
        ok: false,
        category: 'http_error',
        status: `HTTP ${response.status}`,
        model: cfg.model,
        target,
        elapsedMs,
        httpStatus: response.status,
        availableModels,
        message: `转译服务返回异常状态 HTTP ${response.status}（模型：${cfg.model}，请求去向：${target}）。`,
        suggestion:
          response.status === 404
            ? '请检查完整接口路径是否为 OpenAI 兼容的 /v1/chat/completions，并确认目标模型已安装。'
            : '请查看本地模型服务日志，确认服务状态与模型加载是否正常。'
      };
    }

    const bodyResult = await readBoundedText(response, 131072);
    if (!bodyResult.ok) {
      return {
        ok: false,
        category: 'invalid',
        status: 'invalid',
        model: cfg.model,
        target,
        elapsedMs,
        message: '模型返回体超过体积上限（128 KB），无法作为转译解读解析。',
        suggestion: '请选择支持 OpenAI Chat Completions 且能按要求输出简短 JSON 对象的文本对话模型。'
      };
    }

    let payload;
    try {
      payload = JSON.parse(bodyResult.text);
    } catch {
      return {
        ok: false,
        category: 'invalid',
        status: 'invalid',
        model: cfg.model,
        target,
        elapsedMs,
        message: '接口已返回 HTTP 200，但响应内容不是合法 JSON。',
        suggestion: '请确认接口地址正确，并选择支持 OpenAI Chat Completions 且能输出 JSON 的文本对话模型。'
      };
    }

    const content = payload?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      return {
        ok: false,
        category: 'invalid',
        status: 'invalid',
        model: cfg.model,
        target,
        elapsedMs,
        message: '接口响应缺少标准字段 choices[0].message.content。',
        suggestion: '请选择支持 OpenAI Chat Completions 且能输出 JSON 的文本对话模型。'
      };
    }

    let parsedItem;
    try {
      const cleaned = content.trim().replace(/^\x60{3}(?:json)?\s*/i, '').replace(/\s*\x60{3}$/, '');
      parsedItem = JSON.parse(cleaned);
    } catch {
      return {
        ok: false,
        category: 'invalid',
        status: 'invalid',
        model: cfg.model,
        target,
        elapsedMs,
        message: '模型返回内容无法解析为插件约定的 JSON 对象结构。',
        suggestion: '请选择支持指令遵循、能稳定输出 JSON 对象的文本对话模型。'
      };
    }

    if (!parsedItem || typeof parsedItem !== 'object' || Array.isArray(parsedItem) || typeof parsedItem.intent !== 'string') {
      return {
        ok: false,
        category: 'invalid',
        status: 'invalid',
        model: cfg.model,
        target,
        elapsedMs,
        message: '模型返回的 JSON 缺少字符串类型的 intent 字段。',
        suggestion: '请选择支持 OpenAI Chat Completions 且能按要求输出 {"intent","constraints","question"} 的文本对话模型。'
      };
    }

    return {
      ok: true,
      category: 'ok',
      status: 'ok',
      model: cfg.model,
      target,
      elapsedMs,
      message: `连接正常（响应耗时 ${elapsedMs} ms）。当前模型：${cfg.model}，请求去向：${target}。`,
      suggestion: ''
    };
  } catch (e) {
    const elapsedMs = Date.now() - startedAt;
    if (e?.name === 'TimeoutError' || (e?.name === 'AbortError' && !options.signal?.aborted)) {
      return {
        ok: false,
        category: 'timeout',
        status: 'timeout',
        model: cfg.model,
        target,
        elapsedMs,
        message: `连接转译模型超时（已超过 ${cfg.timeoutMs} 毫秒）。`,
        suggestion: '模型可能正在首次冷启动加载，建议先预热模型、更换更轻量模型，或在配置中适当调高 timeoutMs。'
      };
    }
    return {
      ok: false,
      category: 'unavailable',
      status: 'unavailable',
      model: cfg.model,
      target,
      elapsedMs,
      message: `无法连接转译服务（请求去向：${target}）。`,
      suggestion: '请确认模型服务已启动，且接口地址、端口、网络连通性和 HTTPS 证书配置正确。'
    };
  }
}

/**
 * 将诊断结果格式化为清晰易读的多行中文输出文本。
 *
 * @param {Awaited<ReturnType<typeof diagnoseConnection>>} diag
 * @returns {string}
 */
export function formatDiagnosisReport(diag) {
  const lines = [];
  lines.push(diag.ok ? '[连接诊断通过]' : `[连接诊断失败 · ${diag.category}]`);
  if (diag.model) lines.push(`  当前模型：${diag.model}`);
  if (diag.target) lines.push(`  请求去向：${diag.target}`);
  if (typeof diag.elapsedMs === 'number') lines.push(`  检测耗时：${diag.elapsedMs} ms`);
  lines.push(`  诊断结论：${diag.message}`);
  if (diag.availableModels?.length) {
    lines.push(`  可用模型：${diag.availableModels.join('、')}`);
  }
  if (diag.suggestion) {
    lines.push(`  处理建议：${diag.suggestion}`);
  }
  return lines.join('\n');
}
