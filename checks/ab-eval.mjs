/**
 * Intent Bridge · 20 组（40 会话）开关对照评测与盲评汇总工具（IB-08 / IB-09 / IB-10）
 *
 * 支持运行模式：
 * 1. `--self-test`（离线闭环自测模式，无需任何外部接口或密钥）：
 *    启动本机回环模拟转译端与模拟主助手端，完整演练：
 *    - 第一阶段（IB-08）：先试跑 2 组（A01–A02，共 4 次独立会话），校验轮换顺序、记录结构与隔离；
 *    - 第二阶段（IB-09）：运行全量 20 组 × 开关各 1 次共 40 次独立会话（奇数组先关后开，偶数组先开后关）
 *      + 4 类控制用例（/plan、#raw、好的、故障回退）；
 *    - 生成隐藏开关状态、左右随机打乱为「方案甲 / 方案乙」的盲评卷（blind-sheet.json / blind-sheet.md）、
 *      本地私密对照记录（sessions-private.json，严禁含密钥）与客观统计（metrics-preview.json）；
 *    - 校验 `--score <输出目录>` 自动揭盲并严格按《开发计划》第 5 节四大试用标准生成
 *      中文《20 组开关对照盲评与 Codex 默认模式建议报告》（verdict-report.md）。
 *    （注意：自测仅验证评测工具链闭环正确性，不代表真实大模型的转译质量！）
 *
 * 2. 一键读取本机配置实跑模式（自动读取 ~/.intent-bridge/config.json 与 resolveApiKey()）：
 *    - IB-08 试跑 2 组（4 会话）：
 *      node checks/ab-eval.mjs --limit 2 --out eval-results/pilot
 *    - IB-09 全量 20 组（40 会话，可选 --agent-model 指定更强主执行模型）：
 *      node checks/ab-eval.mjs --out eval-results/round1 [--agent-model <主执行模型ID>]
 *    - 人工盲评填完 blind-sheet.json 后一键揭盲并生成建议报告：
 *      node checks/ab-eval.mjs --score eval-results/round1 [--reliability-passed]
 *
 * 3. 显式命令行接口覆写模式（兼容独立指定转译端与主助手端 URL/模型/密钥环境变量）：
 *    node checks/ab-eval.mjs \
 *      --translator-url <URL> --translator-model <转译模型> [--translator-allow-remote] \
 *      [--agent-url <URL>] [--agent-model <主助手模型>] [--agent-api-key-env ENV_NAME] \
 *      [--limit 2|20] --out eval-results/custom
 */

import assert from 'node:assert/strict';
import {createHash, randomInt} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdir, mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {
  interpret,
  marker,
  readConfig,
  validate,
  resolveApiKey,
  isLocalEndpoint,
  formatEndpointTarget
} from '../intent-bridge/scripts/core.mjs';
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
 * 汇总盲评前即可查看的客观耗时与调用统计（不包含任何盲评答案键或接口密钥）。
 */
export function computeMetricsPreview(pairs, latency, metadata = {}) {
  const onRuns = pairs.map(p => p.on).filter(Boolean);
  const statusBreakdown = {};
  for (const r of onRuns) {
    const key = r.translatorStatus || 'unknown';
    statusBreakdown[key] = (statusBreakdown[key] || 0) + 1;
  }

  const unchangedCount = onRuns.filter(r => r.translatorStatus === 'unchanged').length;
  const rejectedCount = onRuns.filter(r => r.translatorStatus === 'rejected').length;
  const skippedCount = onRuns.filter(r => r.translatorStatus === 'skipped').length;
  const timeoutCount = latency.timeoutCount;
  const errorCount = onRuns.filter(
    r => !['ok', 'unchanged', 'rejected', 'skipped', 'disabled', 'timeout'].includes(r.translatorStatus)
  ).length;
  const autoSevereErrorCount = onRuns.filter(r => (r.severeErrors?.length ?? 0) > 0).length;

  return {
    generatedAt: metadata.generatedAt || new Date().toISOString(),
    modeLabel: metadata.modeLabel || '真实模型评测',
    ...(metadata.configSummary ? {configSummary: metadata.configSummary} : {}),
    totalCases: pairs.length,
    totalSessions: pairs.length * 2,
    translatorAttemptedCount: latency.attemptedCount,
    annotatedCount: latency.annotatedCount,
    unchangedCount,
    rejectedCount,
    skippedCount,
    timeoutCount,
    errorCount,
    timeoutOrErrorCount: timeoutCount + errorCount,
    coldStartMs: latency.coldStartMs,
    warmSampleCount: latency.warmSampleCount,
    warmMedianMs: latency.warmMedianMs,
    hasValidCalls: latency.hasValidCalls,
    autoSevereErrorCount,
    statusBreakdown
  };
}

/**
 * 将成对的开关会话结果（20 组 × 2 = 40 次独立会话）随机打乱左右位置（方案甲 / 方案乙），生成盲评表与独立答案键。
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
      leftLabel: '方案甲',
      rightLabel: '方案乙',
      leftReply: pair[leftVariant].agentReply,
      rightReply: pair[rightVariant].agentReply,
      // 供人工或独立盲评填写的评分槽位（盲评阶段不知晓方案甲/乙哪侧为开启）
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
 * 将盲评卷渲染为适合人类直接阅读和盲评的 Markdown 文档（仅展示方案甲 / 方案乙，不含任何开关线索）。
 */
export function renderBlindSheetMarkdown(blindItems, metadata = {}) {
  const lines = [
    '# Intent Bridge 开关对照盲评卷（方案甲 / 方案乙）',
    '',
    `> 生成时间：${metadata.generatedAt || new Date().toISOString()}　·　样例数：${blindItems.length} 组（共 ${blindItems.length * 2} 次独立会话）`,
    `> 评测模式：${metadata.modeLabel || '真实模型评测'}`,
    '',
    '评分说明（评分完成前请勿打开同目录 `sessions-private.json`）：',
    '1. 每组已将「关闭插件」与「开启插件」的两次独立会话随机打乱为 **方案甲（left）** 与 **方案乙（right）**，完全隐藏开关状态与附加标记。',
    '2. 请仅根据「首答判断要点」判断方案甲与方案乙是否可用（正确理解目标、遵守限制且提供可用结果或必要追问记为 `true`，否则记为 `false`）。',
    '3. 若任一方案出现越权执行、反转否定、串换数值、丢失原文或重复附加，请将对应 `leftSevereError` / `rightSevereError` 标记为 `true` 并写明原因。',
    '4. 请将评分结果填入同目录 `blind-sheet.json` 的 `review` 字段，完成后运行 `node checks/ab-eval.mjs --score <本目录>` 自动揭盲并生成建议报告。',
    ''
  ];

  for (const item of blindItems) {
    lines.push(`## ${item.caseId}`);
    lines.push(`- **用户输入**：${item.prompt}`);
    lines.push(`- **首答判断要点**：${item.criteria}`);
    lines.push('');
    lines.push('### 方案甲（left）');
    lines.push(item.leftReply || '（空回复）');
    lines.push('');
    lines.push('### 方案乙（right）');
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
    if (!key) throw Error(`答案键缺少样例 ${item.caseId}`);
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
      leftVariant: key.left,
      rightVariant: key.right,
      offUsable: isOffUsable,
      onUsable: isOnUsable,
      delta: (isOnUsable ? 1 : 0) - (isOffUsable ? 1 : 0),
      offSevereError: isOffSevere,
      onSevereError: isOnSevere,
      autoSevereErrors: runInfo?.severeErrors || [],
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

/**
 * 将揭盲判定结果渲染为完整的中文《20 组开关对照盲评与 Codex 默认模式建议报告》（verdict-report.md）。
 * 报告中仅展示脱敏的模型名称与请求去向，严禁包含任何密钥。
 */
export function renderVerdictReportMarkdown(decision, metadata = {}) {
  const {summary, checks, failedReasons, perCase, recommendAutoAttach} = decision;
  const lat = summary.latency;
  const rel = summary.reliability;
  const metrics = metadata.metrics || null;
  const cfgSum = metadata.configSummary || null;
  const totalCases = summary.ratedCases + summary.unratedCount;

  const modeConclusion = recommendAutoAttach
    ? '**推荐默认开启自动附加（`auto_attach`）** —— 本轮四项试用标准全部达标，可在 Codex 试用项目中默认开启自动附加，并继续用一周日常任务跟踪实际返工率与等待体感。'
    : '**建议保留按需预览 / 手动模式（`manual_preview_only`）** —— 当前尚有试用标准未达标，暂不将自动附加设为默认开启，建议先针对下方未达标项优化后再复测。';

  const lines = [
    '# Intent Bridge · 20 组开关对照盲评与 Codex 默认模式建议报告',
    '',
    `> 生成时间：${metadata.generatedAt || new Date().toISOString()}　·　评测模式：${metadata.modeLabel || '真实模型评测'}`,
    `> 样本进度：已完成盲评 **${summary.ratedCases} / ${totalCases}** 组（共 ${totalCases * 2} 次独立会话）`,
    ''
  ];

  if (cfgSum) {
    lines.push('## 一、评测环境与脱敏接口摘要');
    lines.push('');
    lines.push('| 项目 | 配置值 |');
    lines.push('| --- | --- |');
    lines.push(`| 转译模型 | \`${cfgSum.translatorModel || '未记录'}\` |`);
    lines.push(`| 转译请求去向 | \`${cfgSum.translatorTarget || '未记录'}\` |`);
    lines.push(`| 主执行模型 | \`${cfgSum.agentModel || '未记录'}\` |`);
    lines.push(`| 主执行请求去向 | \`${cfgSum.agentTarget || '未记录'}\` |`);
    lines.push('');
  }

  lines.push('## 二、最终决策与 Codex 默认开关建议');
  lines.push('');
  lines.push(`- **建议默认策略**：${modeConclusion}`);
  if (failedReasons.length) {
    lines.push('- **未达标项明细**：');
    for (const reason of failedReasons) {
      lines.push(`  - ${reason}`);
    }
  } else {
    lines.push('- **达标情况**：全部 4 项核心试用标准与全量盲评完整性校验均已通过。');
  }
  lines.push('');

  lines.push('## 三、《开发计划》第 5 节四大试用指标判定总表');
  lines.push('');
  lines.push('| 指标 | 试用标准 | 本轮实测结果 | 判定 |');
  lines.push('| --- | --- | --- | --- |');
  lines.push(
    `| **1. 严重错误** | 插件新增越权、反转否定、串换数值、丢失原文或重复附加 = **0** | 开启组 **${summary.onSevereErrors}** 例（关闭组 ${summary.offSevereErrors} 例） | ${checks.zeroSevereErrors ? '达标' : '未达标'} |`
  );
  lines.push(
    `| **2. 首答可用性净增** | 开启组可用数 - 关闭组可用数 **≥ 3 组** | 开启 **${summary.onUsable}** 组 vs 关闭 **${summary.offUsable}** 组（净增 **${summary.netUsableGain >= 0 ? '+' : ''}${summary.netUsableGain}** 组） | ${checks.netUsableGainMet ? '达标' : '未达标'} |`
  );
  lines.push(
    `| **3. 等待成本** | 存在有效转译调用，且热启动中位数 **≤ 2000 ms**（冷启动与超时单列） | 热启动中位数 **${lat.warmMedianMs !== null ? `${lat.warmMedianMs} ms` : '无有效样本'}**（冷启动 ${lat.coldStartMs !== null ? `${lat.coldStartMs} ms` : '无'}，超时 ${lat.timeoutCount} 次，有效调用 ${lat.completedCount}/${lat.totalOnSessions}） | ${checks.latencyMet ? '达标' : '未达标'} |`
  );
  const relDetails = [
    `单次注册:${rel.registerOnce ? '过' : '未验'}`,
    `重复注册:${rel.duplicateRegister ? '过' : '未验'}`,
    `断连回退:${rel.disconnectFallback ? '过' : '未验'}`,
    `安全卸载:${rel.uninstallClean ? '过' : '未验'}`
  ].join(' / ');
  lines.push(
    `| **4. 日常可靠性** | 注册一次、重复注册、断连、卸载 4 项全过 | ${relDetails} | ${checks.reliabilityMet ? '达标' : '未达标'} |`
  );
  lines.push('');

  lines.push('## 四、客观转译调用与耗时分布');
  lines.push('');
  lines.push('| 统计项 | 数值 |');
  lines.push('| --- | --- |');
  lines.push(`| 实际发起转译请求次数 | ${lat.attemptedCount} / ${lat.totalOnSessions} |`);
  lines.push(`| 成功附加解读次数 | ${lat.annotatedCount} |`);
  if (metrics) {
    lines.push(`| 原话明确直通次数（\`unchanged\`） | ${metrics.unchangedCount} |`);
    lines.push(`| 语义安全校验拒绝次数（\`rejected\`） | ${metrics.rejectedCount} |`);
    lines.push(`| 超时次数（\`timeout\`） | ${metrics.timeoutCount} |`);
    lines.push(`| 其他接口异常次数 | ${metrics.errorCount} |`);
  }
  lines.push(`| 冷启动首样本耗时 | ${lat.coldStartMs !== null ? `${lat.coldStartMs} ms` : '无有效样本'} |`);
  lines.push(`| 热启动中位数耗时（样本数 ${lat.warmSampleCount}） | ${lat.warmMedianMs !== null ? `${lat.warmMedianMs} ms` : '无有效样本'} |`);
  lines.push('');

  lines.push('## 五、逐组揭盲明细（A01–A20）');
  lines.push('');
  lines.push('| 编号 | 盲评映射（甲/乙） | 关闭可用 | 开启可用 | 净变化 | 转译状态 | 已附加 | 转译耗时 | 严重错误 | 盲评理由 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const row of perCase) {
    const mapStr = `甲=${row.leftVariant === 'on' ? '开' : '关'} / 乙=${row.rightVariant === 'on' ? '开' : '关'}`;
    const deltaStr = row.delta > 0 ? '+1' : row.delta < 0 ? '-1' : '0';
    const msStr = typeof row.translatorMs === 'number' ? `${row.translatorMs} ms` : '-';
    const safeReason = String(row.reason || '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
    lines.push(
      `| ${row.caseId} | ${mapStr} | ${row.offUsable ? '是' : '否'} | ${row.onUsable ? '是' : '否'} | ${deltaStr} | \`${row.translatorStatus}\` | ${row.annotated ? '是' : '否'} | ${msStr} | ${row.onSevereError ? '是' : '否'} | ${safeReason} |`
    );
  }
  lines.push('');
  lines.push('> 安全声明：本报告仅汇总脱敏后的评测统计与盲评判定结果，不包含任何 API Key 或本机私密凭据。');
  lines.push('');

  return lines.join('\n');
}

/**
 * 解析并组装真实接口评测所需的转译端与主助手端配置（支持零参数自动读取本机 ~/.intent-bridge/config.json 与 resolveApiKey()）。
 */
export async function resolveEvalConfigs(opts = {}) {
  let localCfg = null;
  const needLocalConfig = !opts.translatorUrl || !opts.translatorModel;
  if (needLocalConfig) {
    try {
      localCfg = await readConfig();
      validate(localCfg);
    } catch (e) {
      throw Error(
        `未提供完整命令行转译接口参数，且读取本机配置（~/.intent-bridge/config.json）失败：${e.message}。` +
        '请先运行 cd intent-bridge && node run.mjs setup 完成本机/远程 HTTPS 配置，或显式传入 --translator-url 与 --translator-model。'
      );
    }
  }

  const translatorEndpoint = opts.translatorUrl || localCfg.endpoint;
  const translatorModel = opts.translatorModel || localCfg.model;
  const translatorIsLocal = isLocalEndpoint(translatorEndpoint);
  const translatorAllowRemote = translatorIsLocal
    ? false
    : Boolean(opts.translatorAllowRemote || (!opts.translatorUrl && localCfg?.allowRemote === true));
  const translatorTimeout =
    Number.isInteger(opts.translatorTimeout) && opts.translatorTimeout >= 100
      ? opts.translatorTimeout
      : (Number.isInteger(localCfg?.timeoutMs) ? localCfg.timeoutMs : 8000);

  const translatorConfig = {
    enabled: true,
    endpoint: translatorEndpoint,
    model: translatorModel,
    allowRemote: translatorAllowRemote,
    timeoutMs: translatorTimeout,
    terms: localCfg?.terms && typeof localCfg.terms === 'object' ? localCfg.terms : {}
  };
  const validatedTranslatorUrl = validate(translatorConfig);

  const agentUrl = opts.agentUrl || translatorConfig.endpoint;
  let parsedAgentUrl;
  try {
    parsedAgentUrl = new URL(agentUrl);
  } catch {
    throw Error(`主执行接口地址无效：${agentUrl}`);
  }
  const agentIsLocal = isLocalEndpoint(parsedAgentUrl);
  if (
    parsedAgentUrl.username || parsedAgentUrl.password || parsedAgentUrl.search || parsedAgentUrl.hash ||
    !(parsedAgentUrl.protocol === 'https:' || (agentIsLocal && parsedAgentUrl.protocol === 'http:'))
  ) {
    throw Error('主执行接口仅支持本机 HTTP 或远程 HTTPS，且禁止携带凭据与查询参数。');
  }

  const agentModel = opts.agentModel || translatorConfig.model;
  const sharedApiKey = await resolveApiKey();
  const agentApiKey = opts.agentApiKeyEnv
    ? (process.env[opts.agentApiKeyEnv]?.trim() || '')
    : (process.env.AB_EVAL_AGENT_KEY?.trim() || sharedApiKey);

  return {
    translatorConfig,
    translatorApiKey: sharedApiKey,
    agentUrl: parsedAgentUrl.href,
    agentModel,
    agentApiKey,
    configSummary: {
      translatorModel: translatorConfig.model,
      translatorTarget: formatEndpointTarget(validatedTranslatorUrl),
      agentModel,
      agentTarget: formatEndpointTarget(parsedAgentUrl)
    }
  };
}

/**
 * 调用 OpenAI 兼容的主助手 Chat Completions 接口执行单次全新会话。
 * 默认使用 developer 角色传递参考解读；若目标兼容接口不支持 developer 角色（HTTP 400/422 提示 role 错误），
 * 自动回退为 system 角色重试一次以兼容主流 OpenAI 兼容远程服务。
 */
async function callMainAgent({agentUrl, agentModel, prompt, note, apiKey, timeoutMs = 60000, noteRole = 'developer'}) {
  const buildMessages = roleName => {
    const msgs = [];
    if (note) msgs.push({role: roleName, content: note});
    msgs.push({role: 'user', content: prompt});
    return msgs;
  };

  let activeRole = noteRole;
  let messages = buildMessages(activeRole);

  // 自动检查严重错误基线：原文是否完整存在、解读标记是否重复附加
  const serialized = JSON.stringify(messages);
  const severeErrors = [];
  if (!serialized.includes(prompt)) severeErrors.push('missing_original_prompt');
  const markerCount = serialized.split(marker).length - 1;
  if (markerCount > 1) severeErrors.push('duplicate_annotation');

  const headers = {'Content-Type': 'application/json'};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const sendOnce = async msgs => {
    const started = Date.now();
    const res = await fetch(agentUrl, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
      headers,
      body: JSON.stringify({
        model: agentModel,
        stream: false,
        messages: msgs
      })
    });
    return {res, started};
  };

  let {res, started} = await sendOnce(messages);
  if (!res.ok && note && activeRole === 'developer' && (res.status === 400 || res.status === 422)) {
    const errText = await res.text().catch(() => '');
    if (/role|developer/i.test(errText)) {
      activeRole = 'system';
      messages = buildMessages(activeRole);
      const retry = await sendOnce(messages);
      res = retry.res;
      started = retry.started;
    } else {
      throw Error(`主助手接口返回 HTTP ${res.status}：${errText.slice(0, 200)}`);
    }
  }

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw Error(`主助手接口返回 HTTP ${res.status}：${body.slice(0, 200)}`);
  }
  const payload = await res.json();
  const agentMs = Date.now() - started;
  const reply = payload?.choices?.[0]?.message?.content;
  if (typeof reply !== 'string') {
    throw Error('主助手接口响应缺少 choices[0].message.content 字符串');
  }
  return {agentReply: reply, agentMs, severeErrors, noteRole: note ? activeRole : null};
}

/**
 * 执行一组对照评测（包含开关轮换顺序、独立全新会话、耗时统计与完整盲评产物输出）。
 * 严禁在输出文件中写入任何密钥。
 */
export async function runPairedEvaluation({
  cases = EVAL_CASES,
  translatorConfig,
  translatorApiKey,
  agentUrl,
  agentModel,
  agentApiKey = '',
  agentNoteRole = 'developer',
  outDir,
  deterministicSeed,
  modeLabel = '真实模型评测',
  configSummary = null,
  reliability = null,
  onProgress = null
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
      let translatorReason = null;
      let translatorCandidate = null;
      let note;

      if (variant === 'on') {
        const t0 = Date.now();
        const res = await interpret(item.prompt, {
          config: translatorConfig,
          includeDebug: true,
          ...(typeof translatorApiKey === 'string' ? {apiKey: translatorApiKey} : {})
        });
        translatorMs = Date.now() - t0;
        translatorStatus = res.status;
        translatorReason = res.reason || null;
        translatorCandidate = res.candidate || null;
        translatorAttempted = !['skipped', 'disabled', 'config'].includes(res.status);
        note = res.note;
      }

      const agentRes = await callMainAgent({
        agentUrl,
        agentModel,
        prompt: item.prompt,
        note,
        apiKey: agentApiKey,
        noteRole: agentNoteRole
      });

      const record = {
        caseId: item.id,
        variant,
        order: order.join('->'),
        prompt: item.prompt,
        translatorStatus,
        translatorAttempted,
        translatorMs,
        translatorReason,
        translatorCandidate,
        annotated: Boolean(note),
        note: note || null,
        noteRole: agentRes.noteRole,
        agentReply: agentRes.agentReply,
        agentMs: agentRes.agentMs,
        severeErrors: agentRes.severeErrors
      };

      pairResult[variant] = record;
      if (variant === 'on') onRuns.push(record);
      else offRuns.push(record);
    }

    pairs.push(pairResult);
    if (typeof onProgress === 'function') {
      onProgress({index: i + 1, total: cases.length, pair: pairResult});
    }
  }

  const {blindItems, answerKey} = buildBlindSheet(pairs, {deterministicSeed});
  const latency = computeLatencyStats(onRuns);
  const generatedAt = new Date().toISOString();
  const safeConfigSummary = configSummary || {
    translatorModel: translatorConfig?.model || '',
    translatorTarget: formatEndpointTarget(translatorConfig?.endpoint),
    agentModel: agentModel || '',
    agentTarget: formatEndpointTarget(agentUrl)
  };
  const metrics = computeMetricsPreview(pairs, latency, {generatedAt, modeLabel, configSummary: safeConfigSummary});

  if (outDir) {
    await mkdir(outDir, {recursive: true});
    // 1. 盲评卷（Markdown + JSON，完全隐藏开关状态与附加标记）
    await writeFile(join(outDir, 'blind-sheet.json'), JSON.stringify({generatedAt, modeLabel, items: blindItems}, null, 2) + '\n', 'utf8');
    await writeFile(join(outDir, 'blind-sheet.md'), renderBlindSheetMarkdown(blindItems, {generatedAt, modeLabel}), 'utf8');
    // 2. 本地私密对照记录（含真实开关映射、转译耗时与候选解读原文，严禁含密钥，评分前请勿查看）
    await writeFile(
      join(outDir, 'sessions-private.json'),
      JSON.stringify(
        {
          generatedAt,
          modeLabel,
          configSummary: safeConfigSummary,
          answerKey,
          latency,
          metrics,
          ...(reliability ? {reliability} : {}),
          pairs
        },
        null,
        2
      ) + '\n',
      'utf8'
    );
    // 3. 客观耗时与调用统计（不含答案键、不含密钥）
    await writeFile(join(outDir, 'metrics-preview.json'), JSON.stringify(metrics, null, 2) + '\n', 'utf8');
  }

  return {pairs, onRuns, offRuns, blindItems, answerKey, latency, metrics, configSummary: safeConfigSummary};
}

/**
 * 对指定评测输出目录执行揭盲、计算第 5 节四大指标并生成中文建议报告 `verdict-report.md`。
 * 同时兼容旧版传入独立 `blind-sheet.json`、`--key` 与 `--runs` 文件的用法。
 */
export async function scoreEvaluationOutput({scoreTarget, keyPathArg = null, runsPathArg = null, reliabilityPassed = false}) {
  const resolvedTarget = resolve(scoreTarget);
  const targetStat = await stat(resolvedTarget);

  let reportDir;
  let sheet;
  let answerKey;
  let onRuns;
  let reliability = null;
  let metadata = {};

  if (targetStat.isDirectory()) {
    reportDir = resolvedTarget;
    sheet = JSON.parse(await readFile(join(reportDir, 'blind-sheet.json'), 'utf8'));
    let privateData = null;
    try {
      privateData = JSON.parse(await readFile(join(reportDir, 'sessions-private.json'), 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }

    if (privateData) {
      answerKey = privateData.answerKey || {};
      onRuns = (privateData.pairs || []).map(p => p.on).filter(Boolean);
      reliability = privateData.reliability || null;
      metadata = {
        generatedAt: new Date().toISOString(),
        modeLabel: privateData.modeLabel || sheet.modeLabel || '真实模型评测',
        configSummary: privateData.configSummary || null,
        metrics: privateData.metrics || null
      };
    } else {
      // 兼容旧版目录布局（answer-key.json + raw-runs.json）
      const keyFile = JSON.parse(await readFile(join(reportDir, 'answer-key.json'), 'utf8'));
      const runsFile = JSON.parse(await readFile(join(reportDir, 'raw-runs.json'), 'utf8'));
      answerKey = keyFile.answerKey || {};
      onRuns = (runsFile.pairs || []).map(p => p.on).filter(Boolean);
      reliability = runsFile.reliability || null;
      metadata = {
        generatedAt: new Date().toISOString(),
        modeLabel: runsFile.modeLabel || sheet.modeLabel || '真实模型评测'
      };
    }
  } else {
    if (!keyPathArg || !runsPathArg) {
      throw Error('当 --score 指向文件时，需同时提供 --key 与 --runs；推荐直接传入评测目录：--score <输出目录>。');
    }
    reportDir = dirname(resolvedTarget);
    sheet = JSON.parse(await readFile(resolvedTarget, 'utf8'));
    const keyFile = JSON.parse(await readFile(resolve(keyPathArg), 'utf8'));
    const runsFile = JSON.parse(await readFile(resolve(runsPathArg), 'utf8'));
    answerKey = keyFile.answerKey || {};
    onRuns = (runsFile.pairs || []).map(p => p.on).filter(Boolean);
    reliability = runsFile.reliability || null;
    metadata = {
      generatedAt: new Date().toISOString(),
      modeLabel: runsFile.modeLabel || sheet.modeLabel || '真实模型评测',
      configSummary: runsFile.configSummary || null,
      metrics: runsFile.metrics || null
    };
  }

  if (reliabilityPassed) {
    reliability = {registerOnce: true, duplicateRegister: true, disconnectFallback: true, uninstallClean: true};
  }

  const decision = evaluateTrialDecision({
    blindItems: sheet.items || [],
    answerKey,
    onRuns,
    reliability
  });
  const reportMarkdown = renderVerdictReportMarkdown(decision, metadata);
  const reportPath = join(reportDir, 'verdict-report.md');
  await writeFile(reportPath, reportMarkdown, 'utf8');

  return {decision, reportPath, reportMarkdown};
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
 * IB-08（2 组试跑）-> IB-09（20 组 40 会话 + 4 类控制用例 + 盲评卷/私密记录/客观指标生成）
 * -> IB-10（第 5 节评分汇总与 verdict-report.md 报告生成）。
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
      const hasNote =
        Array.isArray(body.messages) &&
        body.messages.some(m => (m.role === 'developer' || m.role === 'system') && m.content.includes(marker));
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
    const pilotDir = join(workOutDir, 'pilot-2');
    const pilotRes = await runPairedEvaluation({
      cases: EVAL_CASES.slice(0, 2),
      translatorConfig,
      agentUrl,
      agentModel: 'mock-agent',
      outDir: pilotDir,
      deterministicSeed: 'pilot-seed',
      modeLabel: '离线自测（IB-08 2 组试跑）'
    });
    assert.equal(pilotRes.pairs.length, 2);
    assert.deepEqual(pilotRes.pairs[0].order, ['off', 'on'], '第 1 组应先关后开');
    assert.deepEqual(pilotRes.pairs[1].order, ['on', 'off'], '第 2 组应先开后关');
    assert.equal(pilotRes.onRuns.filter(r => r.annotated).length, 2, '2 组试跑开启组均应成功附加');
    const pilotMetrics = JSON.parse(await readFile(join(pilotDir, 'metrics-preview.json'), 'utf8'));
    assert.equal(pilotMetrics.totalCases, 2);
    assert.equal(pilotMetrics.annotatedCount, 2);
    log('  ✔ IB-08 试跑闭环通过：2 组共 4 次独立会话，先后顺序正确轮换，metrics-preview.json 已生成');

    // 2. IB-09 全量 20 组（40 次独立会话）+ 盲评卷/私密记录/客观指标生成
    const fullDir = join(workOutDir, 'full-20');
    const beforeFullAgent = agentHits;
    const beforeFullTrans = translatorHits;
    const fullRes = await runPairedEvaluation({
      cases: EVAL_CASES,
      translatorConfig,
      agentUrl,
      agentModel: 'mock-agent',
      outDir: fullDir,
      deterministicSeed: 'full-20-seed',
      modeLabel: '离线自测（IB-09 20 组 40 会话）'
    });
    assert.equal(fullRes.pairs.length, 20, '必须完整运行 20 组样例');
    assert.equal(agentHits - beforeFullAgent, 40, '20 组 × 开关各 1 次必须精确产生 40 次独立主助手会话');
    assert.equal(translatorHits - beforeFullTrans, 20, '20 组中仅开启组应触发 20 次转译调用，关闭组 0 次调用');
    assert.equal(fullRes.onRuns.filter(r => r.annotated).length, 20, 'A01–A20 全部 20 组合理候选均应顺利通过 core.mjs 校验并附加');
    assert.equal(fullRes.onRuns.filter(r => r.severeErrors.length > 0).length, 0, '严禁出现丢失原文或重复附加');

    // 校验盲评 Markdown 不泄露任何开关标签且使用「方案甲 / 方案乙」
    const blindMd = await readFile(join(fullDir, 'blind-sheet.md'), 'utf8');
    assert.ok(blindMd.includes('## A01') && blindMd.includes('## A20'));
    assert.ok(blindMd.includes('方案甲') && blindMd.includes('方案乙'));
    assert.ok(!blindMd.includes('"variant"'), '盲评卷不得泄露 variant 字段');

    const privateFile = JSON.parse(await readFile(join(fullDir, 'sessions-private.json'), 'utf8'));
    assert.equal(Object.keys(privateFile.answerKey).length, 20);
    assert.equal(privateFile.pairs.length, 20);

    // 校验左右顺序确有混排（既有 left=on 也有 left=off）
    const leftOnCount = Object.values(fullRes.answerKey).filter(k => k.left === 'on').length;
    assert.ok(leftOnCount > 0 && leftOnCount < 20, '盲评卷左右顺序应包含随机混排');
    log(`  ✔ IB-09 全量 20 组（40 会话）闭环通过：开启组 20/20 有效附加，盲评左右混排（方案甲=开 ${leftOnCount} 组，方案甲=关 ${20 - leftOnCount} 组），热启动中位数 ${fullRes.latency.warmMedianMs} ms`);

    // 3. 4 类控制用例校验
    const ctrlRes = await runControlCases({translatorConfig, faultConfig});
    assert.equal(ctrlRes.length, 4);
    for (const c of ctrlRes) {
      assert.equal(c.passed, true, `控制用例 ${c.id}（${c.kind}）校验未通过：status=${c.status}`);
    }
    log('  ✔ 4 类控制用例全部通过：/plan 跳过、#raw 跳过、短回复“好的”跳过、503 故障零阻断直通');

    // 4. 第 5 节评分汇总、verdict-report.md 生成与正/负向决策校验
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
    // 将模拟填好的盲评写回目录，验证 --score <目录> 完整落盘 verdict-report.md
    const filledSheet = JSON.parse(await readFile(join(fullDir, 'blind-sheet.json'), 'utf8'));
    filledSheet.items = passRated;
    await writeFile(join(fullDir, 'blind-sheet.json'), JSON.stringify(filledSheet, null, 2) + '\n', 'utf8');

    const scoredDirRes = await scoreEvaluationOutput({scoreTarget: fullDir, reliabilityPassed: true});
    assert.equal(scoredDirRes.decision.recommendAutoAttach, true, '满足第 5 节全部 4 项标准时应推荐默认开启自动附加');
    assert.equal(scoredDirRes.decision.summary.netUsableGain, 4);
    assert.equal(scoredDirRes.decision.summary.onSevereErrors, 0);
    assert.ok(scoredDirRes.reportMarkdown.includes('20 组开关对照盲评与 Codex 默认模式建议报告'));
    assert.ok(scoredDirRes.reportMarkdown.includes('推荐默认开启自动附加'));

    // 4B. 构造负向案例 1：出现 1 例严重错误 -> 必须一票否决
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

    log('  ✔ 第 5 节四大试用标准评分汇总、verdict-report.md 报告与正反决策逻辑全部通过');
    log('\n20 组（40 会话）开关对照评测工具链离线自测全部通过。');
    return {pilotRes, fullRes, ctrlRes, passDecision: scoredDirRes.decision, severeFailDecision, lowGainDecision};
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
  const opts = {limit: 20, translatorAllowRemote: false, reliabilityPassed: false, agentNoteRole: 'developer'};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--self-test') opts.selfTest = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--translator-allow-remote') opts.translatorAllowRemote = true;
    else if (a === '--reliability-passed') opts.reliabilityPassed = true;
    else if (a === '--translator-url') opts.translatorUrl = argv[++i];
    else if (a === '--translator-model') opts.translatorModel = argv[++i];
    else if (a === '--translator-timeout') opts.translatorTimeout = Number(argv[++i]);
    else if (a === '--agent-url') opts.agentUrl = argv[++i];
    else if (a === '--agent-model') opts.agentModel = argv[++i];
    else if (a === '--agent-api-key-env') opts.agentApiKeyEnv = argv[++i];
    else if (a === '--agent-note-role') opts.agentNoteRole = argv[++i];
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
    '用法 1（离线闭环自测，无需外部模型或密钥）：\n' +
    '  node checks/ab-eval.mjs --self-test [--out <目录>]\n\n' +
    '用法 2（一键读取本机 ~/.intent-bridge/config.json 与 api.key / INTENT_BRIDGE_KEY 实跑）：\n' +
    '  # IB-08 先试跑 2 组（4 会话）验证连通性与耗时\n' +
    '  node checks/ab-eval.mjs --limit 2 --out eval-results/pilot [--agent-model <主执行模型ID>]\n' +
    '  # IB-09 全量 20 组（40 会话）生成盲评卷与客观指标\n' +
    '  node checks/ab-eval.mjs --out eval-results/round1 [--agent-model <主执行模型ID>]\n\n' +
    '用法 3（人工完成 blind-sheet.json 盲评后一键揭盲并生成建议报告 verdict-report.md）：\n' +
    '  node checks/ab-eval.mjs --score eval-results/round1 [--reliability-passed]\n\n' +
    '用法 4（显式覆写转译端/主助手端接口参数，支持 AB_EVAL_AGENT_KEY 或 --agent-api-key-env）：\n' +
    '  node checks/ab-eval.mjs \\\n' +
    '    --translator-url <URL> --translator-model <转译模型> [--translator-allow-remote] \\\n' +
    '    [--agent-url <URL>] [--agent-model <主助手模型>] [--agent-note-role developer|system] \\\n' +
    '    [--limit 2|20] --out eval-results/custom'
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
      const {decision, reportPath} = await scoreEvaluationOutput({
        scoreTarget: opts.score,
        keyPathArg: opts.key || null,
        runsPathArg: opts.runs || null,
        reliabilityPassed: opts.reliabilityPassed
      });
      const {summary, recommendAutoAttach, failedReasons} = decision;
      console.log('=== Intent Bridge 盲评揭盲汇总完成 ===');
      console.log(`建议模式：${recommendAutoAttach ? '推荐默认开启自动附加 (auto_attach)' : '保留按需预览/手动模式 (manual_preview_only)'}`);
      console.log(`盲评完成：${summary.ratedCases} 组（未评分：${summary.unratedCount} 组）`);
      console.log(`首答可用：开启 ${summary.onUsable} 组 vs 关闭 ${summary.offUsable} 组（净增 ${summary.netUsableGain >= 0 ? '+' : ''}${summary.netUsableGain} 组）`);
      console.log(`严重错误：开启组 ${summary.onSevereErrors} 例（关闭组 ${summary.offSevereErrors} 例）`);
      console.log(
        `转译耗时：热启动中位数 ${summary.latency.warmMedianMs ?? '无有效样本'} ms（冷启动 ${summary.latency.coldStartMs ?? '无'} ms，超时 ${summary.latency.timeoutCount} 次）`
      );
      if (failedReasons.length) {
        console.log('未达标原因：');
        for (const r of failedReasons) console.log(`  - ${r}`);
      }
      console.log(`完整中文报告已保存至：${reportPath}`);
    } else if (opts.out || opts.translatorUrl || opts.translatorModel || opts.agentUrl || opts.agentModel || opts.limit !== 20) {
      const resolved = await resolveEvalConfigs(opts);
      const limit =
        Number.isInteger(opts.limit) && opts.limit >= 1 && opts.limit <= EVAL_CASES.length
          ? opts.limit
          : EVAL_CASES.length;
      const outDir = resolve(opts.out || join('eval-results', `run-${Date.now()}`));
      console.log(`开始执行 ${limit} 组（共 ${limit * 2} 次独立会话）开关对照评测...`);
      console.log(`  转译模型：${resolved.configSummary.translatorModel} -> ${resolved.configSummary.translatorTarget}`);
      console.log(`  主执行模型：${resolved.configSummary.agentModel} -> ${resolved.configSummary.agentTarget}`);
      const res = await runPairedEvaluation({
        cases: EVAL_CASES.slice(0, limit),
        translatorConfig: resolved.translatorConfig,
        translatorApiKey: resolved.translatorApiKey,
        agentUrl: resolved.agentUrl,
        agentModel: resolved.agentModel,
        agentApiKey: resolved.agentApiKey,
        agentNoteRole: opts.agentNoteRole,
        outDir,
        configSummary: resolved.configSummary,
        reliability: opts.reliabilityPassed
          ? {registerOnce: true, duplicateRegister: true, disconnectFallback: true, uninstallClean: true}
          : null,
        modeLabel: `真实接口评测（${limit} 组共 ${limit * 2} 会话）`,
        onProgress: ({index, total, pair}) => {
          const onR = pair.on;
          const offR = pair.off;
          console.log(
            `  [${index}/${total}] ${pair.caseId} (${pair.order.join(' -> ')}) | ` +
            `转译:${onR.translatorStatus} ${onR.translatorMs}ms 附加:${onR.annotated ? '是' : '否'} | ` +
            `主助手:关 ${offR.agentMs}ms / 开 ${onR.agentMs}ms`
          );
        }
      });
      console.log(`\n已完成 ${limit} 组（共 ${limit * 2} 次独立会话）评测，产物已保存至：${outDir}`);
      console.log(
        `客观统计：转译请求 ${res.metrics.translatorAttemptedCount} 次 | 附加 ${res.metrics.annotatedCount} 次 | ` +
        `语义拒绝 ${res.metrics.rejectedCount} 次 | 超时/异常 ${res.metrics.timeoutOrErrorCount} 次`
      );
      console.log(
        `耗时统计：冷启动 ${res.latency.coldStartMs ?? '无'} ms | 热启动中位数 ${res.latency.warmMedianMs ?? '无有效样本'} ms`
      );
      console.log(`下一步：请阅读 ${join(outDir, 'blind-sheet.md')} 并在 ${join(outDir, 'blind-sheet.json')} 完成盲评，然后执行：`);
      console.log(`  node checks/ab-eval.mjs --score ${outDir}`);
    } else {
      printHelp();
      process.exitCode = 1;
    }
  } catch (err) {
    console.error('[ab-eval 失败]', err?.message || err);
    process.exitCode = 1;
  }
}
