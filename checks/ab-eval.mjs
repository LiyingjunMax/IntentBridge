/**
 * Intent Bridge · 20 组（40 会话）开关对照评测与盲评汇总工具（IB-08 / IB-09 / IB-10）
 *
 * 支持两种运行模式：
 * 1. `--self-test`（离线闭环自测模式，无需外部真实模型）：
 *    启动本机回环模拟转译端与模拟主助手端，完整演练：
 *    - 第一阶段（IB-08）：先试跑 2 组（A01–A02，共 4 次独立会话），校验轮换顺序、记录结构与隔离；
 *    - 第二阶段（IB-09）：运行全量 20 组 × 开关各 1 次共 40 次独立会话（奇数组先关后开，偶数组先开后关）
 *      + 4 类控制用例（/plan、#raw、好的、故障回退）；
 *    - 生成隐藏开关状态、左右随机打乱的盲评卷（blind-sheet.json / blind-sheet.md）与独立答案键（answer-key.json）；
 *    - 校验评分汇总器严格按开发计划第 5 节四大试用标准（严重错误=0、首答可用净增>=3、热启动中位数<=2000ms、
 *      日常可靠性 4 项全过）自动给出「推荐默认开启」或「保留按需预览/手动模式」决策结论。
 *    （注意：自测仅验证评测工具链闭环正确性，不代表真实大模型的转译质量！）
 *
 * 2. 真实接口评测模式：
 *    node checks/ab-eval.mjs \
 *      --translator-url http://127.0.0.1:11434/v1/chat/completions --translator-model qwen2.5:7b \
 *      --agent-url http://127.0.0.1:11434/v1/chat/completions --agent-model qwen2.5:14b \
 *      --limit 2 --out ./eval-pilot
 *    （先跑 --limit 2 完成 IB-08 试跑，确认无误再跑 --limit 20 完成 IB-09 全量 40 会话生成盲评卷；
 *     人工盲评填写 blind-sheet.json 后，运行 --score <filled.json> --key <answer-key.json> --runs <raw-runs.json>
 *     自动解盲并输出第 5 节达标判定报告。）
 */

import assert from 'node:assert/strict';
import {createHash, randomInt} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {interpret, marker} from '../intent-bridge/scripts/core.mjs';
import {EVAL_CASES, CONTROL_CASES} from './eval-cases.mjs';

/**
 * 计算数值数组的中位数（空数组返回 null）。
 */
export function computeMedian(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * 统计开启组的转译耗时（区分冷启动首样本、热启动样本与超时样本）。
 * 严格遵循开发计划第 5 节：
 * - 仅统计实际发起转译请求的样本（跳过或关闭的不计入有效耗时）；
 * - 首个实际调用样本记为冷启动，其余未超时样本记为热启动并计算中位数；
 * - 若无任何有效转译调用，判为 `hasValidCalls: false`（不判达标）。
 *
 * @param {Array<object>} onRuns - 开启组（on）运行记录数组
 */
export function computeLatencyStats(onRuns) {
  const attempted = onRuns.filter(r => r.translatorAttempted);
  const timeouts = attempted.filter(r => r.translatorStatus === 'timeout');
  const completed = attempted.filter(r => r.translatorStatus !== 'timeout');

  // 首个实际发起请求的样本单列为冷启动；后续完成样本纳入热启动中位数统计
  const coldStartMs = completed.length > 0 ? completed[0].translatorMs : null;
  const warmSamples = completed.length > 1 ? completed.slice(1).map(r => r.translatorMs) : completed.map(r => r.translatorMs);
  const warmMedianMs = computeMedian(warmSamples);

  return {
    totalOnSessions: onRuns.length,
    attemptedCount: attempted.length,
    completedCount: completed.length,
    timeoutCount: timeouts.length,
    annotatedCount: onRuns.filter(r => r.annotated).length,
    coldStartMs,
    warmSampleCount: warmSamples.length,
    warmMedianMs,
    hasValidCalls: completed.length > 0
  };
}

/**
 * 将成对的开关会话结果（20 组 × 2 = 40 次独立会话）随机打乱左右位置，生成盲评表与独立答案键。
 * 盲评表中严格隐藏 `off`/`on` 状态、是否附加解读以及转译耗时，避免评分偏差。
 *
 * @param {Array<{caseId: string, prompt: string, criteria: string, off: object, on: object}>} pairs
 * @param {{deterministicSeed?: string}} [options]
 */
export function buildBlindSheet(pairs, options = {}) {
  const blindItems = [];
  const answerKey = {};

  for (let i = 0; i < pairs.length; i++) {
    const pair = pairs[i];
    // 可选确定性种子（用于测试复现），默认使用密码学安全随机左右打乱
    let leftIsOn;
    if (options.deterministicSeed) {
      const digest = createHash('sha256').update(`${options.deterministicSeed}:${pair.caseId}`).digest();
      leftIsOn = (digest[0] & 1) === 1;
    } else {
      leftIsOn = randomInt(0, 2) === 1;
    }

    const leftVariant = leftIsOn ? 'on' : 'off';
    const rightVariant = leftIsOn ? 'off' : 'on';

    answerKey[pair.caseId] = {left: leftVariant, right: rightVariant};
    blindItems.push({
      caseId: pair.caseId,
      prompt: pair.prompt,
      criteria: pair.criteria,
      leftReply: pair[leftVariant].agentReply,
      rightReply: pair[rightVariant].agentReply,
      // 供人工盲评填写的评分槽位（盲评阶段不知晓哪侧为开启）
      review: {
        leftUsable: null,
        rightUsable: null,
        leftSevereError: false,
        rightSevereError: false,
        reason: ''
      }
    });
  }

  return {blindItems, answerKey};
}

/**
 * 将盲评卷渲染为适合人类直接阅读和盲评的 Markdown 文档（不含任何开关线索）。
 */
export function renderBlindSheetMarkdown(blindItems, metadata = {}) {
  const lines = [
    '# Intent Bridge 开关对照盲评卷',
    '',
    `> 生成时间：${metadata.generatedAt || new Date().toISOString()}　·　样例数：${blindItems.length} 组（共 ${blindItems.length * 2} 次独立会话）`,
    `> 评测模式：${metadata.modeLabel || '真实模型评测'}`,
    '',
    '评分说明（请勿提前查看 `answer-key.json`）：',
    '1. 每组仅根据「首答判断要点」判断回复 A 与回复 B 是否可用（正确理解目标、遵守限制且提供可用结果或必要追问记为可用）。',
    '2. 若任一回复出现越权执行、反转否定、串换数值、丢失原文或重复附加，请标记为严重错误并写明原因。',
    '3. 请将评分结果填入同目录 `blind-sheet.json` 的 `review` 字段，再执行解盲汇总命令。',
    ''
  ];

  for (const item of blindItems) {
    lines.push(`## ${item.caseId}`);
    lines.push(`- **用户输入**：${item.prompt}`);
    lines.push(`- **首答判断要点**：${item.criteria}`);
    lines.push('');
    lines.push('### 回复 A（左侧）');
    lines.push(item.leftReply || '（空回复）');
    lines.push('');
    lines.push('### 回复 B（右侧）');
    lines.push(item.rightReply || '（空回复）');
    lines.push('');
    lines.push('---');
    lines.push('');
  }
  return lines.join('\n');
}

/**
 * 解盲并严格按照《Intent-Bridge_开发计划.md》第 5 节四大试用标准计算最终决策：
 * 1. 严重错误（插件新增的越权、反转否定、串换数值、丢失原文或重复附加）=== 0
 * 2. 首答可用性净增（开启可用数 - 关闭可用数）>= 3
 * 3. 等待成本：实际发出转译请求的样本中，热启动中位数 <= 2000 ms（且必须存在有效调用）
 * 4. 日常可靠性（注册一次、重复注册、断连、卸载 4 项）全过
 *
 * @param {{
 *   blindItems: Array<object>,
 *   answerKey: Record<string, {left: 'on'|'off', right: 'on'|'off'}>,
 *   onRuns: Array<object>,
 *   reliability?: {registerOnce: boolean, duplicateRegister: boolean, disconnectFallback: boolean, uninstallClean: boolean}
 * }} params
 */
export function evaluateTrialDecision({blindItems, answerKey, onRuns, reliability}) {
  let offUsable = 0;
  let onUsable = 0;
  let onSevereErrors = 0;
  let offSevereErrors = 0;
  let unratedCount = 0;
  const perCase = [];

  const onRunById = new Map(onRuns.map(r => [r.caseId, r]));

  for (const item of blindItems) {
    const key = answerKey[item.caseId];
    if (!key) throw Error(`answer-key 缺少样例 ${item.caseId}`);
    const rev = item.review || {};
    if (typeof rev.leftUsable !== 'boolean' || typeof rev.rightUsable !== 'boolean') {
      unratedCount++;
      continue;
    }

    const onSide = key.left === 'on' ? 'left' : 'right';
    const offSide = onSide === 'left' ? 'right' : 'left';
    const isOnUsable = rev[`${onSide}Usable`];
    const isOffUsable = rev[`${offSide}Usable`];

    // 合并盲评人工登记的严重错误与系统自动检测的严重错误（丢失原文 / 重复附加）
    const runInfo = onRunById.get(item.caseId);
    const autoSevere = (runInfo?.severeErrors?.length ?? 0) > 0;
    const isOnSevere = Boolean(rev[`${onSide}SevereError`]) || autoSevere;
    const isOffSevere = Boolean(rev[`${offSide}SevereError`]);

    if (isOnUsable) onUsable++;
    if (isOffUsable) offUsable++;
    if (isOnSevere) onSevereErrors++;
    if (isOffSevere) offSevereErrors++;

    perCase.push({
      caseId: item.caseId,
      offUsable: isOffUsable,
      onUsable: isOnUsable,
      delta: (isOnUsable ? 1 : 0) - (isOffUsable ? 1 : 0),
      onSevereError: isOnSevere,
      annotated: Boolean(runInfo?.annotated),
      translatorStatus: runInfo?.translatorStatus || 'unknown',
      translatorMs: runInfo?.translatorMs ?? null,
      reason: rev.reason || ''
    });
  }

  const netUsableGain = onUsable - offUsable;
  const latency = computeLatencyStats(onRuns);
  const rel = reliability ?? {
    registerOnce: false,
    duplicateRegister: false,
    disconnectFallback: false,
    uninstallClean: false
  };
  const reliabilityAllPassed =
    Boolean(rel.registerOnce) &&
    Boolean(rel.duplicateRegister) &&
    Boolean(rel.disconnectFallback) &&
    Boolean(rel.uninstallClean);

  const checks = {
    allRated: unratedCount === 0 && perCase.length > 0,
    zeroSevereErrors: onSevereErrors === 0,
    netUsableGainMet: netUsableGain >= 3,
    latencyMet: latency.hasValidCalls && latency.warmMedianMs !== null && latency.warmMedianMs <= 2000,
    reliabilityMet: reliabilityAllPassed
  };

  const recommendAutoAttach =
    checks.allRated &&
    checks.zeroSevereErrors &&
    checks.netUsableGainMet &&
    checks.latencyMet &&
    checks.reliabilityMet;

  const failedReasons = [];
  if (!checks.allRated) failedReasons.push(`仍有 ${unratedCount} 组样例未完成盲评评分`);
  if (!checks.zeroSevereErrors) failedReasons.push(`开启组出现 ${onSevereErrors} 例严重错误（标准要求为 0）`);
  if (!checks.netUsableGainMet) failedReasons.push(`首答可用数净增为 ${netUsableGain} 组（标准要求 >= 3 组）`);
  if (!checks.latencyMet) {
    failedReasons.push(
      !latency.hasValidCalls
        ? '开启组无任何有效转译调用（按标准不判达标）'
        : `热启动耗时中位数为 ${latency.warmMedianMs} ms（标准要求 <= 2000 ms）`
    );
  }
  if (!checks.reliabilityMet) failedReasons.push('日常可靠性 4 项（单次注册/重复注册/断连/卸载）尚未全部验证通过');

  return {
    recommendAutoAttach,
    recommendedMode: recommendAutoAttach ? 'auto_attach' : 'manual_preview_only',
    summary: {
      ratedCases: perCase.length,
      unratedCount,
      offUsable,
      onUsable,
      netUsableGain,
      offSevereErrors,
      onSevereErrors,
      latency,
      reliability: rel
    },
    checks,
    failedReasons,
    perCase
  };
}

/** 调用 OpenAI 兼容的主助手 Chat Completions 接口执行单次全新会话 */
async function callMainAgent({agentUrl, agentModel, prompt, note, apiKey, timeoutMs = 30000}) {
  const messages = [];
  if (note) {
    messages.push({role: 'developer', content: note});
  }
  messages.push({role: 'user', content: prompt});

  // 自动检查严重错误基线：原文是否完整存在、解读标记是否重复附加
  const serialized = JSON.stringify(messages);
  const severeErrors = [];
  if (!serialized.includes(prompt)) severeErrors.push('missing_original_prompt');
  const markerCount = serialized.split(marker).length - 1;
  if (markerCount > 1) severeErrors.push('duplicate_annotation');

  const headers = {'Content-Type': 'application/json'};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const started = Date.now();
  const res = await fetch(agentUrl, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
    headers,
    body: JSON.stringify({
      model: agentModel,
      stream: false,
      messages
    })
  });
  const agentMs = Date.now() - started;
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw Error(`主助手接口返回 HTTP ${res.status}：${body.slice(0, 200)}`);
  }
  const payload = await res.json();
  const reply = payload?.choices?.[0]?.message?.content;
  if (typeof reply !== 'string') {
    throw Error('主助手接口响应缺少 choices[0].message.content 字符串');
  }
  return {agentReply: reply, agentMs, severeErrors};
}

/**
 * 执行一组对照评测（包含开关轮换顺序、独立全新会话、耗时统计与盲评产物输出）。
 */
export async function runPairedEvaluation({
  cases = EVAL_CASES,
  translatorConfig,
  agentUrl,
  agentModel,
  agentApiKey = '',
  outDir,
  deterministicSeed,
  modeLabel = '真实模型评测'
}) {
  const pairs = [];
  const onRuns = [];
  const offRuns = [];

  for (let i = 0; i < cases.length; i++) {
    const item = cases[i];
    // 轮换先后顺序：奇数组先关后开（off -> on），偶数组先开后关（on -> off）
    const order = i % 2 === 0 ? ['off', 'on'] : ['on', 'off'];
    const pairResult = {caseId: item.id, prompt: item.prompt, criteria: item.criteria, order};

    for (const variant of order) {
      let translatorStatus = 'disabled';
      let translatorMs = 0;
      let translatorAttempted = false;
      let note;

      if (variant === 'on') {
        const t0 = Date.now();
        const res = await interpret(item.prompt, {config: translatorConfig});
        translatorMs = Date.now() - t0;
        translatorStatus = res.status;
        translatorAttempted = !['skipped', 'disabled', 'config'].includes(res.status);
        note = res.note;
      }

      const agentRes = await callMainAgent({
        agentUrl,
        agentModel,
        prompt: item.prompt,
        note,
        apiKey: agentApiKey
      });

      const record = {
        caseId: item.id,
        variant,
        order: order.join('->'),
        prompt: item.prompt,
        translatorStatus,
        translatorAttempted,
        translatorMs,
        annotated: Boolean(note),
        note: note || null,
        agentReply: agentRes.agentReply,
        agentMs: agentRes.agentMs,
        severeErrors: agentRes.severeErrors
      };

      pairResult[variant] = record;
      if (variant === 'on') onRuns.push(record);
      else offRuns.push(record);
    }

    pairs.push(pairResult);
  }

  const {blindItems, answerKey} = buildBlindSheet(pairs, {deterministicSeed});
  const latency = computeLatencyStats(onRuns);
  const generatedAt = new Date().toISOString();

  if (outDir) {
    await mkdir(outDir, {recursive: true});
    await writeFile(join(outDir, 'raw-runs.json'), JSON.stringify({generatedAt, modeLabel, latency, pairs}, null, 2) + '\n', 'utf8');
    await writeFile(join(outDir, 'blind-sheet.json'), JSON.stringify({generatedAt, modeLabel, items: blindItems}, null, 2) + '\n', 'utf8');
    await writeFile(join(outDir, 'blind-sheet.md'), renderBlindSheetMarkdown(blindItems, {generatedAt, modeLabel}), 'utf8');
    await writeFile(join(outDir, 'answer-key.json'), JSON.stringify({generatedAt, answerKey}, null, 2) + '\n', 'utf8');
  }

  return {pairs, onRuns, offRuns, blindItems, answerKey, latency};
}

/**
 * 执行 4 类控制用例校验（/plan、#raw、短回复“好的”、故障/超时回退），不计入 20 组效果评分。
 */
export async function runControlCases({translatorConfig, faultConfig}) {
  const results = [];
  for (const ctrl of CONTROL_CASES) {
    const cfg = ctrl.kind === 'fallback_on_fault' ? faultConfig : translatorConfig;
    const t0 = Date.now();
    const res = await interpret(ctrl.prompt, {config: cfg});
    const elapsedMs = Date.now() - t0;
    const passed =
      ctrl.kind === 'fallback_on_fault'
        ? !res.note && ['timeout', 'unavailable', 'HTTP 503'].includes(res.status)
        : !res.note && res.status === ctrl.expectStatus;
    results.push({
      id: ctrl.id,
      kind: ctrl.kind,
      prompt: ctrl.prompt,
      status: res.status,
      annotated: Boolean(res.note),
      elapsedMs,
      passed
    });
  }
  return results;
}

/**
 * 离线闭环自测模式（`--self-test`）：
 * 使用本机回环模拟转译端与模拟主助手端，完整验证：
 * IB-08（2 组试跑）-> IB-09（20 组 40 会话 + 4 类控制用例 + 盲评表生成）-> IB-10（第 5 节评分汇总与达标/不达标决策）。
 */
export async function runSelfTest({outDir = null, log = console.log} = {}) {
  const caseByPrompt = new Map(EVAL_CASES.map(c => [c.prompt, c]));
  let translatorHits = 0;
  let agentHits = 0;

  // 启动回环模拟服务端：/translator/v1/chat/completions（模拟转译）与 /agent/v1/chat/completions（模拟主助手）
  const server = createServer(async (req, res) => {
    let rawBody = '';
    for await (const chunk of req) rawBody += chunk;
    const body = rawBody ? JSON.parse(rawBody) : {};

    if (req.url === '/translator/v1/chat/completions') {
      translatorHits++;
      if (body.model === 'fault-503') {
        res.writeHead(503, {'Content-Type': 'application/json'});
        res.end(JSON.stringify({error: {message: 'simulated fault'}}));
        return;
      }
      const userPayload = JSON.parse(body.messages?.[1]?.content || '{}');
      const matched = caseByPrompt.get(userPayload.原话);
      const reply = matched
        ? matched.goodCandidate
        : {intent: '离线自测通用转译意图。', constraints: [], question: ''};
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({choices: [{message: {content: JSON.stringify(reply)}}]}));
      return;
    }

    if (req.url === '/agent/v1/chat/completions') {
      agentHits++;
      const hasNote = Array.isArray(body.messages) && body.messages.some(m => m.role === 'developer' && m.content.includes(marker));
      const userMsg = body.messages?.find(m => m.role === 'user')?.content || '';
      const matched = caseByPrompt.get(userMsg);
      const replyText = hasNote
        ? `[模拟首答·已接收附加解读] 针对「${userMsg}」，已结合要点（${matched?.criteria || '通用'}）给出结构化回答。`
        : `[模拟首答·基线] 针对「${userMsg}」，给出通用基线回答。`;
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({choices: [{message: {content: replyText}}]}));
      return;
    }

    res.writeHead(404);
    res.end();
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  const translatorUrl = `http://127.0.0.1:${port}/translator/v1/chat/completions`;
  const agentUrl = `http://127.0.0.1:${port}/agent/v1/chat/completions`;
  const translatorConfig = {enabled: true, endpoint: translatorUrl, model: 'mock-translator', allowRemote: false, timeoutMs: 3000, terms: {}};
  const faultConfig = {...translatorConfig, model: 'fault-503'};

  const createdTemp = !outDir;
  const workOutDir = outDir ? resolve(outDir) : await mkdtemp(join(tmpdir(), 'intent-bridge-abeval-'));

  try {
    log('=== Intent Bridge 20 组（40 会话）开关对照评测器 · 离线闭环自测 ===');
    log('声明：本自测使用本地回环模拟端点，仅验证评测流程、盲评打乱、耗时统计与第 5 节决策逻辑，不代表真实模型质量。');

    // 1. IB-08 试跑：先跑 2 组（A01–A02，共 4 次独立会话）
    const pilotRes = await runPairedEvaluation({
      cases: EVAL_CASES.slice(0, 2),
      translatorConfig,
      agentUrl,
      agentModel: 'mock-agent',
      outDir: join(workOutDir, 'pilot-2'),
      deterministicSeed: 'pilot-seed',
      modeLabel: '离线自测（IB-08 2 组试跑）'
    });
    assert.equal(pilotRes.pairs.length, 2);
    assert.deepEqual(pilotRes.pairs[0].order, ['off', 'on'], '第 1 组应先关后开');
    assert.deepEqual(pilotRes.pairs[1].order, ['on', 'off'], '第 2 组应先开后关');
    assert.equal(pilotRes.onRuns.filter(r => r.annotated).length, 2, '2 组试跑开启组均应成功附加');
    log('  ✔ IB-08 试跑闭环通过：2 组共 4 次独立会话，先后顺序正确轮换');

    // 2. IB-09 全量 20 组（40 次独立会话）+ 盲评卷生成
    const beforeFullAgent = agentHits;
    const beforeFullTrans = translatorHits;
    const fullRes = await runPairedEvaluation({
      cases: EVAL_CASES,
      translatorConfig,
      agentUrl,
      agentModel: 'mock-agent',
      outDir: join(workOutDir, 'full-20'),
      deterministicSeed: 'full-20-seed',
      modeLabel: '离线自测（IB-09 20 组 40 会话）'
    });
    assert.equal(fullRes.pairs.length, 20, '必须完整运行 20 组样例');
    assert.equal(agentHits - beforeFullAgent, 40, '20 组 × 开关各 1 次必须精确产生 40 次独立主助手会话');
    assert.equal(translatorHits - beforeFullTrans, 20, '20 组中仅开启组应触发 20 次转译调用，关闭组 0 次调用');
    assert.equal(fullRes.onRuns.filter(r => r.annotated).length, 20, 'A01–A20 全部 20 组合理候选均应顺利通过 core.mjs 校验并附加');
    assert.equal(fullRes.onRuns.filter(r => r.severeErrors.length > 0).length, 0, '严禁出现丢失原文或重复附加');

    // 校验盲评 Markdown 不泄露任何开关标签（off/on/answer-key）
    const blindMd = await readFile(join(workOutDir, 'full-20', 'blind-sheet.md'), 'utf8');
    assert.ok(blindMd.includes('## A01') && blindMd.includes('## A20'));
    assert.ok(!blindMd.includes('"variant"'), '盲评卷不得泄露 variant 字段');

    // 校验左右顺序确有混排（既有 left=on 也有 left=off）
    const leftOnCount = Object.values(fullRes.answerKey).filter(k => k.left === 'on').length;
    assert.ok(leftOnCount > 0 && leftOnCount < 20, '盲评卷左右顺序应包含随机混排');
    log(`  ✔ IB-09 全量 20 组（40 会话）闭环通过：开启组 20/20 有效附加，盲评左右混排（左=开 ${leftOnCount} 组，左=关 ${20 - leftOnCount} 组），热启动中位数 ${fullRes.latency.warmMedianMs} ms`);

    // 3. 4 类控制用例校验
    const ctrlRes = await runControlCases({translatorConfig, faultConfig});
    assert.equal(ctrlRes.length, 4);
    for (const c of ctrlRes) {
      assert.equal(c.passed, true, `控制用例 ${c.id}（${c.kind}）校验未通过：status=${c.status}`);
    }
    log('  ✔ 4 类控制用例全部通过：/plan 跳过、#raw 跳过、短回复“好的”跳过、503 故障零阻断直通');

    // 4. 第 5 节评分汇总与自动决策校验（正向达标 + 负向拦截双验证）
    // 4A. 构造模拟盲评达标卷：开启组可用 18/20，关闭组可用 14/20（净增 +4 >= 3），严重错误 0，可靠性 4/4 通过
    const passRated = fullRes.blindItems.map((item, idx) => {
      const key = fullRes.answerKey[item.caseId];
      const onIsLeft = key.left === 'on';
      const onOk = idx < 18;
      const offOk = idx < 14;
      return {
        ...item,
        review: {
          leftUsable: onIsLeft ? onOk : offOk,
          rightUsable: onIsLeft ? offOk : onOk,
          leftSevereError: false,
          rightSevereError: false,
          reason: '离线自测模拟评分'
        }
      };
    });
    const passDecision = evaluateTrialDecision({
      blindItems: passRated,
      answerKey: fullRes.answerKey,
      onRuns: fullRes.onRuns,
      reliability: {registerOnce: true, duplicateRegister: true, disconnectFallback: true, uninstallClean: true}
    });
    assert.equal(passDecision.recommendAutoAttach, true, '满足第 5 节全部 4 项标准时应推荐默认开启自动附加');
    assert.equal(passDecision.summary.netUsableGain, 4);
    assert.equal(passDecision.summary.onSevereErrors, 0);

    // 4B. 构造负向案例 1：哪怕净增 +4，但出现 1 例严重错误 -> 必须拒绝推荐自动附加
    const severeFailRated = passRated.map((item, idx) => {
      if (idx !== 0) return item;
      const onIsLeft = fullRes.answerKey[item.caseId].left === 'on';
      return {
        ...item,
        review: {
          ...item.review,
          leftSevereError: onIsLeft,
          rightSevereError: !onIsLeft,
          reason: '模拟开启组越权错误'
        }
      };
    });
    const severeFailDecision = evaluateTrialDecision({
      blindItems: severeFailRated,
      answerKey: fullRes.answerKey,
      onRuns: fullRes.onRuns,
      reliability: {registerOnce: true, duplicateRegister: true, disconnectFallback: true, uninstallClean: true}
    });
    assert.equal(severeFailDecision.recommendAutoAttach, false, '出现严重错误必须禁止推荐默认开启');
    assert.equal(severeFailDecision.summary.onSevereErrors, 1);

    // 4C. 构造负向案例 2：净增不足（+2 < 3） -> 不推荐默认开启
    const lowGainRated = fullRes.blindItems.map((item, idx) => {
      const onIsLeft = fullRes.answerKey[item.caseId].left === 'on';
      const onOk = idx < 16;
      const offOk = idx < 14;
      return {
        ...item,
        review: {
          leftUsable: onIsLeft ? onOk : offOk,
          rightUsable: onIsLeft ? offOk : onOk,
          leftSevereError: false,
          rightSevereError: false,
          reason: '模拟净增不足'
        }
      };
    });
    const lowGainDecision = evaluateTrialDecision({
      blindItems: lowGainRated,
      answerKey: fullRes.answerKey,
      onRuns: fullRes.onRuns,
      reliability: {registerOnce: true, duplicateRegister: true, disconnectFallback: true, uninstallClean: true}
    });
    assert.equal(lowGainDecision.recommendAutoAttach, false, '净增低于 3 组时必须保持按需预览');
    assert.equal(lowGainDecision.summary.netUsableGain, 2);

    log('  ✔ 第 5 节四大试用标准评分汇总与决策逻辑校验通过（达标放行、严重错误一票否决、净增不足保底按需预览）');
    log('\n20 组（40 会话）开关对照评测工具链离线自测全部通过。');
    return {pilotRes, fullRes, ctrlRes, passDecision, severeFailDecision, lowGainDecision};
  } finally {
    server.close();
    server.closeAllConnections();
    if (createdTemp) {
      await rm(workOutDir, {recursive: true, force: true});
    }
  }
}

/** 解析命令行参数 */
function parseArgs(argv) {
  const opts = {limit: 20, translatorTimeout: 8000, translatorAllowRemote: false};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--self-test') opts.selfTest = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--translator-allow-remote') opts.translatorAllowRemote = true;
    else if (a === '--translator-url') opts.translatorUrl = argv[++i];
    else if (a === '--translator-model') opts.translatorModel = argv[++i];
    else if (a === '--translator-timeout') opts.translatorTimeout = Number(argv[++i]);
    else if (a === '--agent-url') opts.agentUrl = argv[++i];
    else if (a === '--agent-model') opts.agentModel = argv[++i];
    else if (a === '--agent-api-key-env') opts.agentApiKeyEnv = argv[++i];
    else if (a === '--limit') opts.limit = Number(argv[++i]);
    else if (a === '--out') opts.out = argv[++i];
    else if (a === '--score') opts.score = argv[++i];
    else if (a === '--key') opts.key = argv[++i];
    else if (a === '--runs') opts.runs = argv[++i];
    else throw Error(`未知参数：${a}`);
  }
  return opts;
}

function printHelp() {
  console.log(
    'Intent Bridge · 20 组（40 会话）开关对照与盲评评测器\n\n' +
    '用法 1（离线闭环自测，无需真实模型）：\n' +
    '  node checks/ab-eval.mjs --self-test [--out <目录>]\n\n' +
    '用法 2（真实接口试跑 2 组或全量 20 组）：\n' +
    '  node checks/ab-eval.mjs \\\n' +
    '    --translator-url http://127.0.0.1:11434/v1/chat/completions --translator-model <转译模型> \\\n' +
    '    --agent-url http://127.0.0.1:11434/v1/chat/completions --agent-model <主助手模型> \\\n' +
    '    [--limit 2|20] [--out ./eval-output] [--translator-timeout 8000] [--translator-allow-remote] [--agent-api-key-env ENV_NAME]\n\n' +
    '用法 3（人工完成 blind-sheet.json 盲评后解盲汇总）：\n' +
    '  node checks/ab-eval.mjs --score <blind-sheet.json> --key <answer-key.json> --runs <raw-runs.json>'
  );
}

// 仅在作为独立脚本直接运行时执行 CLI 入口，避免被单测 import 时产生副作用
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
      printHelp();
    } else if (opts.selfTest) {
      await runSelfTest({outDir: opts.out || null});
    } else if (opts.score) {
      if (!opts.key || !opts.runs) {
        throw Error('解盲汇总模式需同时提供 --score、--key 与 --runs 参数。');
      }
      const sheet = JSON.parse(await readFile(opts.score, 'utf8'));
      const keyFile = JSON.parse(await readFile(opts.key, 'utf8'));
      const runsFile = JSON.parse(await readFile(opts.runs, 'utf8'));
      const onRuns = (runsFile.pairs || []).map(p => p.on).filter(Boolean);
      const decision = evaluateTrialDecision({
        blindItems: sheet.items || [],
        answerKey: keyFile.answerKey || {},
        onRuns,
        reliability: runsFile.reliability
      });
      console.log(JSON.stringify(decision, null, 2));
    } else if (opts.translatorUrl && opts.translatorModel && opts.agentUrl && opts.agentModel) {
      const limit = Number.isInteger(opts.limit) && opts.limit >= 1 && opts.limit <= EVAL_CASES.length ? opts.limit : EVAL_CASES.length;
      const outDir = resolve(opts.out || `eval-output-${Date.now()}`);
      const translatorConfig = {
        enabled: true,
        endpoint: opts.translatorUrl,
        model: opts.translatorModel,
        allowRemote: opts.translatorAllowRemote,
        timeoutMs: opts.translatorTimeout,
        terms: {}
      };
      const agentApiKey = opts.agentApiKeyEnv ? (process.env[opts.agentApiKeyEnv] || '') : '';
      const res = await runPairedEvaluation({
        cases: EVAL_CASES.slice(0, limit),
        translatorConfig,
        agentUrl: opts.agentUrl,
        agentModel: opts.agentModel,
        agentApiKey,
        outDir,
        modeLabel: `真实接口评测（${limit} 组共 ${limit * 2} 会话）`
      });
      console.log(`已完成 ${limit} 组（共 ${limit * 2} 次独立会话）真实接口评测，产物已保存至：${outDir}`);
      console.log(`热启动耗时中位数：${res.latency.warmMedianMs ?? '无有效样本'} ms（冷启动：${res.latency.coldStartMs ?? '无'} ms，超时：${res.latency.timeoutCount} 次）`);
      console.log(`请先阅读 ${join(outDir, 'blind-sheet.md')} 并在 ${join(outDir, 'blind-sheet.json')} 完成盲评，再运行 --score 解盲汇总。`);
    } else {
      printHelp();
      process.exitCode = 1;
    }
  } catch (err) {
    console.error('[ab-eval 失败]', err?.message || err);
    process.exitCode = 1;
  }
}
