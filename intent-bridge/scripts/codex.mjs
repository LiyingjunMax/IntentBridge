/**
 * Intent Bridge · Codex CLI 项目级接入、停用与安全卸载向导（IB-06）
 *
 * 设计目标与安全边界：
 * 1. 仅操作目标项目目录内的 `<projectDir>/.codex/hooks.json`，绝不擅自修改宿主机全局 `~/.codex`。
 * 2. 写入或移除前先展示清晰的变更前后差异（Diff 预览）；交互模式下需显式输入 y/yes 确认，支持 --dry-run 演练与 --yes 非交互确认。
 * 3. 修改已有 `.codex/hooks.json` 前自动备份原始文件（保留首次原始备份 `.intent-bridge.bak` 不被覆盖，并更新最近一次备份 `.intent-bridge.last.bak`）。
 * 4. 幂等合并与去重：重复接入或插件目录迁移后重接，只保留 1 条本插件记录，原有其他事件与第三方钩子顺序、字段 100% 不变。
 * 5. 不支持格式安全降级：遇到损坏 JSON 或不兼容结构时绝不改动用户的 `.codex/hooks.json`，自动调用 prepare 生成 `generated/codex.json` 片段并安全退出。
 * 6. 停用（disable）、重新启用（enable）与精确卸载（uninstall）：卸载仅删除本插件条目，若检测到安装后存在其他钩子的人工修改，明确提示并完整保留所有修改。
 */

import {createHash} from 'node:crypto';
import {mkdir, readFile, writeFile, rename, rm, access} from 'node:fs/promises';
import {dirname, join, resolve, relative, isAbsolute} from 'node:path';
import {createInterface} from 'node:readline/promises';

/** 项目级备份与本地状态文件名（均位于 <projectDir>/.codex/ 下） */
export const HOOKS_FILENAME = 'hooks.json';
export const ORIGINAL_BACKUP_FILENAME = 'hooks.json.intent-bridge.bak';
export const LAST_BACKUP_FILENAME = 'hooks.json.intent-bridge.last.bak';
export const STATE_FILENAME = '.intent-bridge-state.json';

/** 判断是否为普通 JSON 对象（非 null、非数组） */
function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

/** 深拷贝 JSON 兼容对象 */
function cloneJson(val) {
  return JSON.parse(JSON.stringify(val));
}

/** 格式化 JSON 文本（2 空格缩进 + 末尾换行） */
function formatJson(obj) {
  return JSON.stringify(obj, null, 2) + '\n';
}

/** 计算文本 SHA-256 摘要，用于精确比对非本插件配置是否发生后续人工修改 */
function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** 递归对对象键排序后序列化，生成稳定的结构指纹（不受空格或格式变化干扰） */
function canonicalJson(val) {
  if (Array.isArray(val)) return '[' + val.map(canonicalJson).join(',') + ']';
  if (isPlainObject(val)) {
    const keys = Object.keys(val).sort();
    return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalJson(val[k])).join(',') + '}';
  }
  return JSON.stringify(val);
}

/** 检查路径是否存在 */
async function fileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * 构造当前机器上的 Codex `UserPromptSubmit` 钩子命令对象。
 * 与 `run.mjs` 的 `prepare()` 保持完全一致的路径安全检查与引号格式。
 *
 * @param {string} pluginRoot - intent-bridge 根目录绝对路径
 * @param {string} [nodeExecPath=process.execPath] - Node.js 可执行文件路径
 * @returns {{type: 'command', command: string, timeout: number}}
 */
export function buildCodexHookCommand(pluginRoot, nodeExecPath = process.execPath) {
  const hookScript = join(pluginRoot, 'scripts', 'hook.mjs').replaceAll('\\', '/');
  const node = nodeExecPath.replaceAll('\\', '/');
  for (const file of [node, hookScript]) {
    if (/["$!%\x60\r\n]/.test(file)) {
      throw Error('请将程序放到不含引号、变量符号或换行的路径。');
    }
  }
  return {
    type: 'command',
    command: `"${node}" "${hookScript}" codex`,
    timeout: 30
  };
}

/**
 * 判断一条 Codex 钩子项是否属于 Intent Bridge（兼容旧路径、Windows/Linux 斜杠与不同 Node 路径）。
 *
 * @param {unknown} entry - 单条钩子定义对象
 * @returns {boolean}
 */
export function isIntentBridgeCodexHook(entry) {
  if (!isPlainObject(entry)) return false;
  if (entry.type !== undefined && entry.type !== 'command') return false;
  if (typeof entry.command !== 'string') return false;
  return /(?:^|[\s"'\\/])scripts[\\/]hook\.mjs["']?\s+codex(?:\s|$)/i.test(entry.command.trim());
}

/**
 * 校验并解析项目 `.codex/hooks.json` 的结构兼容性。
 * 一旦发现损坏 JSON、顶层非对象、hooks 非对象、UserPromptSubmit 非数组或元素结构不兼容，
 * 返回 `{supported: false, reason}`，交由上层执行「不改原文件、生成手动片段」的安全降级策略。
 *
 * @param {string|null} rawText - 文件原文；不存在时传 null
 * @returns {{supported: boolean, exists: boolean, data?: object, reason?: string}}
 */
export function inspectCodexHooksJson(rawText) {
  if (rawText === null) {
    return {supported: true, exists: false, data: {hooks: {}}};
  }
  const trimmed = rawText.replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    return {supported: false, exists: true, reason: '配置文件为空，无法安全合并。'};
  }
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (e) {
    return {supported: false, exists: true, reason: `JSON 语法解析失败（${e.message}）。`};
  }
  if (!isPlainObject(parsed)) {
    return {supported: false, exists: true, reason: '顶层 JSON 必须是普通对象（不能为数组或原始值）。'};
  }
  if (parsed.hooks !== undefined && !isPlainObject(parsed.hooks)) {
    return {supported: false, exists: true, reason: '字段 "hooks" 必须是普通对象。'};
  }
  const ups = parsed.hooks?.UserPromptSubmit;
  if (ups !== undefined) {
    if (!Array.isArray(ups)) {
      return {supported: false, exists: true, reason: '字段 "hooks.UserPromptSubmit" 必须是数组。'};
    }
    for (let i = 0; i < ups.length; i++) {
      const group = ups[i];
      if (!isPlainObject(group)) {
        return {supported: false, exists: true, reason: `hooks.UserPromptSubmit[${i}] 不是普通对象，结构不兼容。`};
      }
      if (!Array.isArray(group.hooks)) {
        return {supported: false, exists: true, reason: `hooks.UserPromptSubmit[${i}].hooks 缺失或不是数组，结构不兼容。`};
      }
      for (let j = 0; j < group.hooks.length; j++) {
        if (!isPlainObject(group.hooks[j])) {
          return {supported: false, exists: true, reason: `hooks.UserPromptSubmit[${i}].hooks[${j}] 不是普通对象，结构不兼容。`};
        }
      }
    }
  }
  return {supported: true, exists: true, data: parsed};
}

/**
 * 统计配置对象中已存在的 Intent Bridge Codex 钩子条目列表。
 */
export function findIntentBridgeCodexHooks(configObj) {
  const matches = [];
  const ups = configObj?.hooks?.UserPromptSubmit;
  if (!Array.isArray(ups)) return matches;
  for (let gi = 0; gi < ups.length; gi++) {
    const group = ups[gi];
    if (!Array.isArray(group?.hooks)) continue;
    for (let hi = 0; hi < group.hooks.length; hi++) {
      const item = group.hooks[hi];
      if (isIntentBridgeCodexHook(item)) {
        matches.push({groupIndex: gi, hookIndex: hi, entry: item});
      }
    }
  }
  return matches;
}

/**
 * 幂等合并 Intent Bridge 钩子到目标配置对象：
 * - 若已存在 1 条或多条本插件记录（含旧路径），原地更新首条并剔除多余重复项，始终只保留 1 条。
 * - 若尚无本插件记录，在 `hooks.UserPromptSubmit` 末尾追加 1 组 `{hooks: [cmd]}`。
 * - 原有其他事件（如 PreToolUse、PostToolUse）与第三方钩子顺序、字段 100% 不变。
 *
 * @param {object} baseObj - 已通过 inspectCodexHooksJson 校验的配置对象
 * @param {{type: 'command', command: string, timeout: number}} cmd - 本插件钩子对象
 * @returns {{merged: object, action: 'inserted'|'updated'|'unchanged', removedDuplicates: number}}
 */
export function mergeCodexHooks(baseObj, cmd) {
  const next = cloneJson(baseObj);
  if (!isPlainObject(next.hooks)) next.hooks = {};
  if (!Array.isArray(next.hooks.UserPromptSubmit)) next.hooks.UserPromptSubmit = [];

  let foundFirst = false;
  let changed = false;
  let removedDuplicates = 0;
  const newUps = [];

  for (const group of next.hooks.UserPromptSubmit) {
    const newGroupHooks = [];
    for (const item of group.hooks) {
      if (isIntentBridgeCodexHook(item)) {
        if (!foundFirst) {
          foundFirst = true;
          const same =
            item.type === cmd.type &&
            item.command === cmd.command &&
            item.timeout === cmd.timeout;
          if (!same) changed = true;
          newGroupHooks.push({...cmd});
        } else {
          removedDuplicates++;
          changed = true;
        }
      } else {
        newGroupHooks.push(item);
      }
    }
    // 仅当该分组原本就有钩子且因去重变空时移除该空分组；用户原本保留的其他分组不动
    if (newGroupHooks.length > 0 || group.hooks.length === 0) {
      newUps.push({...group, hooks: newGroupHooks});
    }
  }

  let action = 'unchanged';
  if (!foundFirst) {
    newUps.push({hooks: [{...cmd}]});
    action = 'inserted';
  } else if (changed) {
    action = 'updated';
  }

  next.hooks.UserPromptSubmit = newUps;
  return {merged: next, action, removedDuplicates};
}

/**
 * 从目标配置对象中精确剔除所有 Intent Bridge 钩子条目，完整保留其余全部事件与第三方钩子。
 * 若剔除后某个分组的 `hooks` 变空，则清理该空分组；若 `UserPromptSubmit` 变空数组，则清理该空事件键，
 * 确保输出始终是合法的 Codex JSON 配置（如 `{"hooks":{}}`）。
 *
 * @param {object} baseObj - 已通过 inspectCodexHooksJson 校验的配置对象
 * @returns {{stripped: object, removedCount: number, hasRemainingHooks: boolean}}
 */
export function removeCodexHooks(baseObj) {
  const next = cloneJson(baseObj);
  if (!isPlainObject(next.hooks) || !Array.isArray(next.hooks.UserPromptSubmit)) {
    return {
      stripped: next,
      removedCount: 0,
      hasRemainingHooks: hasAnyHooks(next)
    };
  }

  let removedCount = 0;
  const remainingGroups = [];

  for (const group of next.hooks.UserPromptSubmit) {
    const kept = [];
    let removedInGroup = 0;
    for (const item of group.hooks) {
      if (isIntentBridgeCodexHook(item)) {
        removedCount++;
        removedInGroup++;
      } else {
        kept.push(item);
      }
    }
    // 若分组因删除本插件条目而变空，则一并清理该空分组；保留所有包含第三方钩子的分组
    if (kept.length > 0 || removedInGroup === 0) {
      remainingGroups.push({...group, hooks: kept});
    }
  }

  if (remainingGroups.length === 0 && removedCount > 0) {
    delete next.hooks.UserPromptSubmit;
  } else {
    next.hooks.UserPromptSubmit = remainingGroups;
  }

  return {
    stripped: next,
    removedCount,
    hasRemainingHooks: hasAnyHooks(next)
  };
}

/** 判断配置对象中是否仍包含任意钩子事件条目 */
function hasAnyHooks(configObj) {
  if (!isPlainObject(configObj?.hooks)) return false;
  for (const val of Object.values(configObj.hooks)) {
    if (Array.isArray(val) && val.length > 0) return true;
  }
  return false;
}

/** 计算“剔除本插件条目后剩余配置”的规范化指纹，用于判断用户是否在接入后人工修改了其他钩子 */
function computeNonPluginFingerprint(configObj) {
  const {stripped} = removeCodexHooks(configObj);
  return sha256(canonicalJson(stripped));
}

/**
 * 基于最长公共子序列（LCS）生成简洁易读的文本行差异预览（类似 unified diff）。
 *
 * @param {string|null} beforeText - 变更前文件内容（新建文件时为 null）
 * @param {string} afterText - 变更后文件内容
 * @param {string} fileLabel - 展示用的目标路径标签
 * @returns {string}
 */
export function renderLineDiff(beforeText, afterText, fileLabel) {
  const beforeLines = beforeText === null ? [] : beforeText.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  const afterLines = afterText === null ? [] : afterText.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');

  const n = beforeLines.length;
  const m = afterLines.length;
  // 构建 LCS 动态规划表（hooks.json 通常几十行，O(n*m) 极快）
  const dp = Array.from({length: n + 1}, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (beforeLines[i] === afterLines[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
      else dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const out = [];
  out.push(`--- ${beforeText === null ? '/dev/null（将新建文件）' : `${fileLabel}（变更前）`}`);
  out.push(`+++ ${fileLabel}（变更后）`);

  let i = 0;
  let j = 0;
  let hasChanges = false;
  while (i < n || j < m) {
    if (i < n && j < m && beforeLines[i] === afterLines[j]) {
      out.push(`  ${beforeLines[i]}`);
      i++;
      j++;
    } else if (j < m && (i === n || dp[i][j + 1] >= dp[i + 1][j])) {
      out.push(`+ ${afterLines[j]}`);
      hasChanges = true;
      j++;
    } else {
      out.push(`- ${beforeLines[i]}`);
      hasChanges = true;
      i++;
    }
  }
  if (!hasChanges) {
    out.push('（无内容变更）');
  }
  return out.join('\n');
}

/** 原子写入文本文件（临时文件 + rename，避免中途中断破坏原配置） */
async function atomicWriteFile(filePath, content) {
  await mkdir(dirname(filePath), {recursive: true});
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  await writeFile(tmpPath, content, 'utf8');
  await rename(tmpPath, filePath);
}

/** 读取目标项目路径集合与当前状态 */
function getProjectPaths(projectDir) {
  const absProject = resolve(projectDir);
  const codexDir = join(absProject, '.codex');
  return {
    projectDir: absProject,
    codexDir,
    hooksFile: join(codexDir, HOOKS_FILENAME),
    originalBackupFile: join(codexDir, ORIGINAL_BACKUP_FILENAME),
    lastBackupFile: join(codexDir, LAST_BACKUP_FILENAME),
    stateFile: join(codexDir, STATE_FILENAME)
  };
}

/** 安全读取项目级本地状态文件 `.codex/.intent-bridge-state.json` */
async function readProjectState(stateFile) {
  try {
    const raw = await readFile(stateFile, 'utf8');
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** 判断目标目录是否位于插件源码目录内部，用于交互模式防呆提醒 */
function isInsidePluginRoot(projectDir, pluginRoot) {
  const rel = relative(resolve(pluginRoot), resolve(projectDir));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * 解析 `codex` 子命令的参数，支持：
 * `codex [status|install|disable|enable|uninstall] [--project <dir>] [--dry-run] [--yes|-y]`
 *
 * @param {string[]} rawArgs - `codex` 之后的参数数组
 * @returns {{subcommand: string|null, projectDir: string, projectSpecified: boolean, dryRun: boolean, yes: boolean}}
 */
export function parseCodexArgs(rawArgs = []) {
  let subcommand = null;
  let projectDir = process.cwd();
  let projectSpecified = false;
  let dryRun = false;
  let yes = false;

  for (let i = 0; i < rawArgs.length; i++) {
    const token = rawArgs[i];
    if (token === '--dry-run') {
      dryRun = true;
    } else if (token === '--yes' || token === '-y') {
      yes = true;
    } else if (token === '--project' || token === '-p') {
      const next = rawArgs[i + 1];
      if (!next || next.startsWith('-')) {
        throw Error('参数 --project 后必须提供目标项目目录路径。');
      }
      projectDir = next;
      projectSpecified = true;
      i++;
    } else if (token.startsWith('--project=')) {
      const val = token.slice('--project='.length).trim();
      if (!val) throw Error('参数 --project= 后必须提供目标项目目录路径。');
      projectDir = val;
      projectSpecified = true;
    } else if (!token.startsWith('-') && !subcommand) {
      subcommand = token.toLowerCase();
    } else {
      throw Error(`未知的 codex 子命令参数：${token}`);
    }
  }

  return {subcommand, projectDir: resolve(projectDir), projectSpecified, dryRun, yes};
}

/**
 * 查询目标项目的 Intent Bridge Codex 接入状态（只读，不修改任何文件）。
 */
export async function getCodexProjectStatus({projectDir, pluginRoot}) {
  const paths = getProjectPaths(projectDir);
  const exists = await fileExists(paths.hooksFile);
  const rawText = exists ? await readFile(paths.hooksFile, 'utf8') : null;
  const inspected = inspectCodexHooksJson(rawText);
  const state = await readProjectState(paths.stateFile);
  const backupExists = await fileExists(paths.originalBackupFile);

  if (!inspected.supported) {
    return {
      status: 'unsupported_format',
      projectDir: paths.projectDir,
      hooksFile: paths.hooksFile,
      exists,
      supported: false,
      reason: inspected.reason,
      pluginCount: 0,
      hasOriginalBackup: backupExists,
      state
    };
  }

  const matches = findIntentBridgeCodexHooks(inspected.data);
  const expectedCmd = buildCodexHookCommand(pluginRoot);
  const exactMatch = matches.length === 1 && matches[0].entry.command === expectedCmd.command;

  let status = 'not_installed';
  if (matches.length > 0) {
    status = matches.length > 1 ? 'duplicate' : exactMatch ? 'installed' : 'outdated_path';
  } else if (state?.status === 'disabled') {
    status = 'disabled';
  }

  return {
    status,
    projectDir: paths.projectDir,
    hooksFile: paths.hooksFile,
    exists,
    supported: true,
    pluginCount: matches.length,
    pluginCommands: matches.map(m => m.entry.command),
    expectedCommand: expectedCmd.command,
    hasOriginalBackup: backupExists,
    state
  };
}

/**
 * 格式化项目级状态摘要文本。
 */
export function formatCodexStatus(info) {
  const statusMap = {
    installed: '已接入（当前路径一致，已激活 1 条钩子）',
    outdated_path: '已接入（路径与当前插件目录不一致，建议运行 codex install 原地更新）',
    duplicate: `检测到 ${info.pluginCount} 条重复的 Intent Bridge 钩子（建议运行 codex install 自动去重为 1 条）`,
    disabled: '已停用（项目内已暂停自动附加，可用 start.cmd / node run.mjs chat 按需预览；运行 codex enable 可重新开启）',
    not_installed: '未接入',
    unsupported_format: `配置格式暂不支持自动合并（${info.reason}）`
  };
  const lines = [
    'Codex 项目级接入状态：',
    `  目标项目：${info.projectDir}`,
    `  钩子文件：${info.hooksFile}（${info.exists ? '已存在' : '尚未创建'}）`,
    `  接入状态：${statusMap[info.status] || info.status}`,
    `  原始备份：${info.hasOriginalBackup ? join(dirname(info.hooksFile), ORIGINAL_BACKUP_FILENAME) : '无'}`
  ];
  if (info.pluginCommands?.length) {
    lines.push(`  已注册命令：${info.pluginCommands.join(' | ')}`);
  }
  return lines.join('\n');
}

/**
 * 备份已存在的 `.codex/hooks.json`：
 * - 首次修改前写入 `.intent-bridge.bak`（若已存在则绝不覆盖，始终保留最初纯净备份）
 * - 每次修改前更新 `.intent-bridge.last.bak` 作为最近一次修改前的即时快照
 */
async function backupExistingHooksFile(paths, rawText) {
  const backedUp = [];
  if (rawText === null) return backedUp;
  await mkdir(paths.codexDir, {recursive: true});
  if (!(await fileExists(paths.originalBackupFile))) {
    await writeFile(paths.originalBackupFile, rawText, 'utf8');
    backedUp.push(paths.originalBackupFile);
  }
  await writeFile(paths.lastBackupFile, rawText, 'utf8');
  backedUp.push(paths.lastBackupFile);
  return backedUp;
}

/**
 * 检测卸载/停用时用户是否在安装后对 `.codex/hooks.json` 中的其他钩子进行过人工修改。
 */
async function detectManualModifications(paths, currentData, state) {
  const currentNonPluginFp = computeNonPluginFingerprint(currentData);
  // 优先与安装时记录的非插件部分规范化指纹比对
  if (state?.nonPluginFingerprint && state.nonPluginFingerprint !== currentNonPluginFp) {
    return true;
  }
  // 若本地状态文件被手工删掉但原始备份仍在，则与原始备份的非插件部分比对
  if (!state?.nonPluginFingerprint && (await fileExists(paths.originalBackupFile))) {
    try {
      const bakRaw = await readFile(paths.originalBackupFile, 'utf8');
      const bakInspected = inspectCodexHooksJson(bakRaw);
      if (bakInspected.supported) {
        const bakNonPluginFp = computeNonPluginFingerprint(bakInspected.data);
        if (bakNonPluginFp !== currentNonPluginFp) return true;
      }
    } catch {
      // 备份不可读时不误报
    }
  }
  return false;
}

/**
 * 执行不支持格式时的安全降级：不触碰目标 `.codex/hooks.json`，调用 prepare 生成手动参考片段。
 */
async function handleUnsupportedFormat({paths, reason, pluginRoot, prepare, log}) {
  const snippetPath = join(pluginRoot, 'generated', 'codex.json');
  if (typeof prepare === 'function') {
    await prepare();
  }
  const message =
    `[已安全降级] 目标项目的 ${paths.hooksFile} 格式不受自动合并支持：${reason}\n` +
    `未修改任何项目文件。已为您在 ${snippetPath} 生成本机专用接入片段，请手工核对后参考合并。`;
  log(message);
  return {
    ok: false,
    status: 'unsupported_format',
    fallback: true,
    changed: false,
    reason,
    hooksFile: paths.hooksFile,
    snippetPath,
    message
  };
}

/**
 * 在交互模式下向用户确认是否应用差异；支持传入外部 askFn（例如控制台复用 readline）。
 */
async function confirmApply(promptText, askFn) {
  if (typeof askFn === 'function') {
    const answer = await askFn(promptText);
    if (answer === null) return false;
    const cleaned = String(answer).trim().toLowerCase();
    return cleaned === 'y' || cleaned === 'yes';
  }
  const rl = createInterface({input: process.stdin, output: process.stdout, crlfDelay: Infinity, historySize: 0});
  const iter = rl[Symbol.asyncIterator]();
  try {
    process.stdout.write(promptText);
    const next = await iter.next();
    if (next.done) return false;
    const cleaned = String(next.value).trim().toLowerCase();
    return cleaned === 'y' || cleaned === 'yes';
  } finally {
    rl.close();
  }
}

/**
 * 安装或重新启用项目级 Codex 钩子（`codex install` / `codex enable`）。
 */
export async function installCodexProject({
  projectDir,
  pluginRoot,
  dryRun = false,
  yes = false,
  mode = 'install',
  prepare,
  askFn,
  log = console.log
}) {
  const paths = getProjectPaths(projectDir);
  const exists = await fileExists(paths.hooksFile);
  const rawText = exists ? await readFile(paths.hooksFile, 'utf8') : null;
  const inspected = inspectCodexHooksJson(rawText);

  if (!inspected.supported) {
    return handleUnsupportedFormat({paths, reason: inspected.reason, pluginRoot, prepare, log});
  }

  const cmd = buildCodexHookCommand(pluginRoot);
  const {merged, action, removedDuplicates} = mergeCodexHooks(inspected.data, cmd);
  const nextText = formatJson(merged);
  const diff = renderLineDiff(rawText, nextText, paths.hooksFile);
  const state = await readProjectState(paths.stateFile);

  if (action === 'unchanged' && state?.status === 'installed') {
    log(`项目 ${paths.projectDir} 已接入当前版本的 Intent Bridge（仅 1 条记录），无需重复修改。`);
    return {
      ok: true,
      status: 'already_installed',
      changed: false,
      hooksFile: paths.hooksFile,
      diff
    };
  }

  log(`\n将对目标项目执行 Codex ${mode === 'enable' ? '重新启用' : '项目级接入'}：${paths.projectDir}`);
  if (removedDuplicates > 0) {
    log(`提示：检测到原有 ${removedDuplicates + 1} 条重复的 Intent Bridge 记录，本次将自动去重并仅保留 1 条。`);
  }
  log('\n变更差异预览（Diff）：');
  log(diff);

  if (dryRun) {
    log('\n[演练模式 --dry-run] 仅预览差异，未写入任何文件。');
    return {
      ok: true,
      status: 'dry_run',
      changed: false,
      hooksFile: paths.hooksFile,
      diff
    };
  }

  if (!yes) {
    const confirmed = await confirmApply(
      '\n确认应用上述更改吗？输入 y 或 yes 确认，直接回车或输入 n / /cancel 取消 > ',
      askFn
    );
    if (!confirmed) {
      log('已取消操作，未修改任何项目文件。');
      return {
        ok: true,
        status: 'cancelled',
        changed: false,
        hooksFile: paths.hooksFile,
        diff
      };
    }
  }

  const backups = await backupExistingHooksFile(paths, rawText);
  await atomicWriteFile(paths.hooksFile, nextText);

  const now = new Date().toISOString();
  const nextState = {
    version: 1,
    status: 'installed',
    installedAt: state?.installedAt || now,
    updatedAt: now,
    pluginCommand: cmd.command,
    hooksFileSha256: sha256(nextText),
    nonPluginFingerprint: computeNonPluginFingerprint(merged),
    hadPreexistingFile: state?.hadPreexistingFile ?? exists
  };
  await atomicWriteFile(paths.stateFile, formatJson(nextState));

  log(`\n已完成 Codex 项目级${mode === 'enable' ? '重新启用' : '接入'}：${paths.hooksFile}`);
  if (backups.length) {
    log(`已自动备份原配置：${paths.originalBackupFile}`);
  }
  log(
    '后续启用步骤（Codex CLI 安全信任要求）：\n' +
    '  1. 在该项目目录启动 Codex，并确认该项目已被标记为受信任（trusted）。\n' +
    '  2. Codex CLI（如 0.177.4+）首次检测到新增或变更的项目钩子时，会弹出 "Hooks need review" 审阅提示（也可在会话内输入 /hooks），请审阅并信任本插件钩子后即可生效。\n' +
    '  3. 若需随时暂停或回退：运行 node run.mjs codex disable --project "' + paths.projectDir + '" 停用，或运行 node run.mjs codex uninstall --project "' + paths.projectDir + '" 卸载。'
  );

  return {
    ok: true,
    status: mode === 'enable' ? 'enabled' : action,
    changed: true,
    removedDuplicates,
    hooksFile: paths.hooksFile,
    backupFile: backups.length ? paths.originalBackupFile : null,
    diff
  };
}

/**
 * 停用或卸载项目级 Codex 钩子（`codex disable` / `codex uninstall`）：
 * - 仅精确剔除 Intent Bridge 自身条目，原有第三方钩子与安装后用户人工修改的其他钩子 100% 保留。
 * - 卸载时对比安装快照指纹，若检测到后续人工修改则明确输出保留提示。
 */
export async function detachCodexProject({
  projectDir,
  pluginRoot,
  dryRun = false,
  yes = false,
  mode = 'uninstall',
  prepare,
  askFn,
  log = console.log
}) {
  const paths = getProjectPaths(projectDir);
  const exists = await fileExists(paths.hooksFile);
  const state = await readProjectState(paths.stateFile);

  if (!exists) {
    if (mode === 'uninstall' && state && !dryRun) {
      await rm(paths.stateFile, {force: true});
    }
    log(`项目 ${paths.projectDir} 不存在 ${paths.hooksFile}，无需${mode === 'disable' ? '停用' : '卸载'}。`);
    return {
      ok: true,
      status: 'not_installed',
      changed: false,
      manualEditsPreserved: false,
      hooksFile: paths.hooksFile
    };
  }

  const rawText = await readFile(paths.hooksFile, 'utf8');
  const inspected = inspectCodexHooksJson(rawText);
  if (!inspected.supported) {
    return handleUnsupportedFormat({paths, reason: inspected.reason, pluginRoot, prepare, log});
  }

  const {stripped, removedCount, hasRemainingHooks} = removeCodexHooks(inspected.data);
  const manualEditsDetected = await detectManualModifications(paths, inspected.data, state);

  if (removedCount === 0) {
    if (mode === 'uninstall' && state && !dryRun) {
      await rm(paths.stateFile, {force: true});
    }
    if (mode === 'disable' && state?.status === 'disabled') {
      log(`项目 ${paths.projectDir} 的 Intent Bridge 钩子已处于停用状态。`);
      return {
        ok: true,
        status: 'already_disabled',
        changed: false,
        manualEditsPreserved: manualEditsDetected,
        hooksFile: paths.hooksFile
      };
    }
    log(`项目 ${paths.hooksFile} 中未发现 Intent Bridge 条目，未做任何修改。`);
    return {
      ok: true,
      status: 'not_found',
      changed: false,
      manualEditsPreserved: manualEditsDetected,
      hooksFile: paths.hooksFile
    };
  }

  const nextText = formatJson(stripped);
  const diff = renderLineDiff(rawText, nextText, paths.hooksFile);
  const actionLabel = mode === 'disable' ? '停用' : '卸载';

  log(`\n将对目标项目执行 Codex ${actionLabel}：${paths.projectDir}`);
  if (manualEditsDetected) {
    log('提示：检测到接入后存在其他钩子的人工修改，本次将仅移除 Intent Bridge 条目，完整保留您的其余修改。');
  }
  log('\n变更差异预览（Diff）：');
  log(diff);

  if (dryRun) {
    log('\n[演练模式 --dry-run] 仅预览差异，未写入任何文件。');
    return {
      ok: true,
      status: 'dry_run',
      changed: false,
      removedCount,
      manualEditsPreserved: manualEditsDetected,
      hooksFile: paths.hooksFile,
      diff
    };
  }

  if (!yes) {
    const confirmed = await confirmApply(
      `\n确认执行${actionLabel}吗？输入 y 或 yes 确认，直接回车或输入 n / /cancel 取消 > `,
      askFn
    );
    if (!confirmed) {
      log(`已取消${actionLabel}，未修改任何项目文件。`);
      return {
        ok: true,
        status: 'cancelled',
        changed: false,
        removedCount: 0,
        manualEditsPreserved: manualEditsDetected,
        hooksFile: paths.hooksFile,
        diff
      };
    }
  }

  await backupExistingHooksFile(paths, rawText);
  await atomicWriteFile(paths.hooksFile, nextText);

  if (mode === 'disable') {
    const now = new Date().toISOString();
    const nextState = {
      version: 1,
      status: 'disabled',
      installedAt: state?.installedAt || now,
      updatedAt: now,
      pluginCommand: state?.pluginCommand || buildCodexHookCommand(pluginRoot).command,
      hooksFileSha256: sha256(nextText),
      nonPluginFingerprint: computeNonPluginFingerprint(stripped),
      hadPreexistingFile: state?.hadPreexistingFile ?? true
    };
    await atomicWriteFile(paths.stateFile, formatJson(nextState));
    log(`\n已停用当前项目的 Intent Bridge 自动附加（共移除 ${removedCount} 条本插件激活条目）。`);
    if (manualEditsDetected) {
      log('检测到后续其他钩子修改，已仅移除 Intent Bridge 条目并完整保留其余配置。');
    }
    log('提示：您仍可通过 start.cmd 或 node run.mjs chat 进行按需预览；重新开启请运行 node run.mjs codex enable --project "' + paths.projectDir + '"。');
  } else {
    await rm(paths.stateFile, {force: true});
    log(`\n已从 ${paths.hooksFile} 安全卸载 Intent Bridge（共移除 ${removedCount} 条本插件条目）。`);
    if (manualEditsDetected) {
      log('检测到后续其他钩子修改，已仅移除 Intent Bridge 条目并完整保留其余配置。');
    } else if (hasRemainingHooks) {
      log('已完整保留该项目原有的其他钩子配置。');
    }
  }

  return {
    ok: true,
    status: mode === 'disable' ? 'disabled' : 'uninstalled',
    changed: true,
    removedCount,
    hasRemainingHooks,
    manualEditsPreserved: manualEditsDetected,
    hooksFile: paths.hooksFile,
    diff
  };
}

/**
 * 命令行及控制台共用的 `codex` 向导总入口。
 *
 * @param {string[]} rawArgs - 子命令与选项参数
 * @param {{pluginRoot: string, prepare?: () => Promise<void>, askFn?: (prompt: string) => Promise<string|null>, log?: (...args: any[]) => void}} ctx
 */
export async function runCodexCommand(rawArgs, {pluginRoot, prepare, askFn, log = console.log}) {
  const parsed = parseCodexArgs(rawArgs);
  let {subcommand, projectDir, projectSpecified, dryRun, yes} = parsed;

  // 若未指定子命令：交互式向导展示当前状态并引导用户选择；非交互环境输出状态与帮助
  if (!subcommand) {
    const canAsk = typeof askFn === 'function' || (process.stdin.isTTY && process.stdout.isTTY);
    if (!canAsk) {
      const info = await getCodexProjectStatus({projectDir, pluginRoot});
      log(formatCodexStatus(info));
      log(
        '\n常用子命令：\n' +
        '  node run.mjs codex status [--project <目录>]              查看项目接入状态\n' +
        '  node run.mjs codex install [--project <目录>] [--dry-run] [--yes]   预览差异、备份并合并接入\n' +
        '  node run.mjs codex disable [--project <目录>] [--dry-run] [--yes]   停用当前项目自动附加\n' +
        '  node run.mjs codex enable [--project <目录>] [--dry-run] [--yes]    重新启用当前项目自动附加\n' +
        '  node run.mjs codex uninstall [--project <目录>] [--dry-run] [--yes] 安全卸载（保留其余钩子与后续修改）'
      );
      return {ok: true, status: 'help', info};
    }

    // 交互式选择项目目录与操作
    const rl = typeof askFn === 'function'
      ? null
      : createInterface({input: process.stdin, output: process.stdout, crlfDelay: Infinity, historySize: 0});
    const iter = rl ? rl[Symbol.asyncIterator]() : null;
    const ask = async prompt => {
      if (typeof askFn === 'function') return askFn(prompt);
      process.stdout.write(prompt);
      const next = await iter.next();
      return next.done ? null : next.value;
    };

    try {
      if (!projectSpecified) {
        if (isInsidePluginRoot(projectDir, pluginRoot)) {
          log(`注意：当前目录（${projectDir}）是 Intent Bridge 插件源码目录本身，通常应接入到您的业务项目目录。`);
        }
        const dirAns = await ask(`请输入要接入的 Codex 目标项目目录（直接回车使用 ${projectDir}，输入 /cancel 取消）\n> `);
        if (dirAns === null || dirAns.trim() === '/cancel' || dirAns.trim() === '/exit') {
          log('已取消 Codex 接入向导，未修改任何文件。');
          return {ok: true, status: 'cancelled', changed: false};
        }
        if (dirAns.trim()) projectDir = resolve(dirAns.trim());
      }

      const info = await getCodexProjectStatus({projectDir, pluginRoot});
      log('\n' + formatCodexStatus(info));
      const opAns = await ask(
        '\n请选择操作：1 接入/更新(install)  2 停用(disable)  3 重新启用(enable)  4 卸载(uninstall)  回车或 /cancel 退出\n> '
      );
      if (opAns === null) return {ok: true, status: 'cancelled', changed: false};
      const choice = opAns.trim().toLowerCase();
      const map = {'1': 'install', install: 'install', '2': 'disable', disable: 'disable', '3': 'enable', enable: 'enable', '4': 'uninstall', uninstall: 'uninstall'};
      if (!map[choice]) {
        log('已退出 Codex 向导，未修改任何文件。');
        return {ok: true, status: 'cancelled', changed: false};
      }
      subcommand = map[choice];

      // 复用当前问答流完成后续确认，避免关闭后再重新打开 stdin
      if (subcommand === 'install' || subcommand === 'enable') {
        return await installCodexProject({projectDir, pluginRoot, dryRun, yes, mode: subcommand, prepare, askFn: ask, log});
      }
      return await detachCodexProject({projectDir, pluginRoot, dryRun, yes, mode: subcommand, prepare, askFn: ask, log});
    } finally {
      rl?.close();
    }
  }

  // 当显式调用 install/enable 且在交互模式下未传 --project、且当前目录就是插件源码目录本身时，提醒用户确认目标目录
  if (
    (subcommand === 'install' || subcommand === 'enable') &&
    !yes &&
    !dryRun &&
    !projectSpecified &&
    isInsidePluginRoot(projectDir, pluginRoot)
  ) {
    log(`注意：当前工作目录（${projectDir}）是 Intent Bridge 插件源码目录本身。若要接入其他项目，请取消后使用 --project <目标项目目录>。`);
  }

  switch (subcommand) {
    case 'status': {
      const info = await getCodexProjectStatus({projectDir, pluginRoot});
      log(formatCodexStatus(info));
      return {ok: true, status: info.status, info};
    }
    case 'install':
    case 'enable':
      return installCodexProject({projectDir, pluginRoot, dryRun, yes, mode: subcommand, prepare, askFn, log});
    case 'disable':
    case 'uninstall':
      return detachCodexProject({projectDir, pluginRoot, dryRun, yes, mode: subcommand, prepare, askFn, log});
    default:
      throw Error(`未知的 codex 操作：${subcommand}。支持：status、install、disable、enable、uninstall。`);
  }
}
