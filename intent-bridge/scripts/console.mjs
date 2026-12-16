/**
 * Intent Bridge 连续中文预览控制台
 *
 * 设计要点：
 * 1. 所有输入均由 Node 逐行读取，绝不转交系统命令解释器（PowerShell / CMD）。
 * 2. 启动与模式切换时明确标示当前所处模式（手动模式零调用 / AI 预览模式显示模型与请求去向）。
 * 3. 默认单行回车即提交，同时支持 /paste、/multi、"""、<<< 显式多行粘贴并在 /send（或配对结束符）后整段单次提交。
 * 4. 内置 /test（同 /check）一键诊断连接；模型服务断开或超时时不崩溃，支持继续输入或切换 /manual 恢复。
 * 5. 退出时明确提示边界，避免用户退出后继续向系统终端误输中文。
 */

import {createInterface} from 'node:readline/promises';
import {Writable} from 'node:stream';
import {configPath, readConfig, validate, interpret, skip} from './core.mjs';
import {formatEndpointTarget, diagnoseConnection, formatDiagnosisReport} from './diagnostics.mjs';

export async function chat({setup, prepare, info, codex, key, offline = false}) {
  // 真实 TTY 下读取密钥时静音回显，防止密钥明文出现在终端屏幕上
  let muteOutput = false;
  const controlledOutput = new Writable({
    write(chunk, encoding, callback) {
      if (!muteOutput) process.stdout.write(chunk, encoding);
      callback();
    }
  });
  const rl = createInterface({input: process.stdin, output: controlledOutput, crlfDelay: Infinity, historySize: 0});
  const lines = rl[Symbol.asyncIterator]();

  /** 读取原始一行（保留多行草稿内部的缩进与空格；secret=true 时在 TTY 下隐藏输入回显） */
  async function readRawLine(title, {secret = false} = {}) {
    process.stdout.write(title);
    const shouldMute = Boolean(secret && process.stdin.isTTY && process.stdout.isTTY);
    if (shouldMute) muteOutput = true;
    try {
      const line = await lines.next();
      if (shouldMute) process.stdout.write('\n');
      return line.done ? null : line.value;
    } finally {
      muteOutput = false;
    }
  }

  /** 读取并去除首尾空白的一行（用于单行指令与配置问答） */
  async function ask(title, options = {}) {
    const line = await readRawLine(title, options);
    return line === null ? null : line.trim();
  }

  let active;
  let activeTarget = '';

  /** 读取本机配置并更新当前模式状态 */
  async function load() {
    active = undefined;
    activeTarget = '';
    try {
      const cfg = await readConfig();
      const url = validate(cfg);
      if (cfg.enabled === false) {
        console.log('配置中已关闭 AI 转译（enabled: false），当前为手动模式。');
        return;
      }
      active = cfg;
      activeTarget = formatEndpointTarget(url);
      console.log(`AI 预览已开启。模型 ${cfg.model}，请求发往 ${activeTarget}（仅预览解读，不会向主助手提交主任务）。`);
    } catch (e) {
      if (e.code === 'ENOENT') console.log('尚未配置转译模型，当前处于手动模式。');
      else console.log(`请检查配置文件 ${configPath}（${e.message}），当前处于手动模式。`);
    }
  }

  /** 输出当前模式横幅与常用操作说明 */
  function help() {
    if (!active) {
      console.log('当前模式：手动模式（不会调用任何 AI 模型）。每次提交会生成一段可复制的转译请求，不会向主助手提交主任务。');
    } else {
      console.log(`当前模式：AI 预览模式。模型 ${active.model}，请求发往 ${activeTarget}（仅预览解读，不会向主助手提交主任务）。`);
    }
    console.log(
      '单行输入：直接打字或粘贴一行中文，回车提交，无需加引号。\n' +
      '多行提交：输入 /paste（或 /multi、"""、<<<）进入多行粘贴模式，连续输入后单独一行输入 /send 整段提交，输入 /cancel 放弃草稿。\n' +
      '常用命令：/setup 配置或重配模型   /key 管理远程密钥   /test 诊断连接   /codex Codex 项目接入向导   /ai 读取已有配置   /manual 手动模式   /help 帮助   /exit 退出'
    );
  }

  /** 收集多行整段草稿，仅在明确收到 /send（或配对结束符）后合并为一条原话返回 */
  async function collectMultiLine(endMarker, initialText = '') {
    const buffer = [];
    if (initialText) buffer.push(initialText);
    const endHint = endMarker ? `/send 或 ${endMarker}` : '/send';
    console.log(`已进入多行输入模式：请粘贴或连续输入多行中文（可含空行）。单独一行输入 ${endHint} 整段提交，输入 /cancel 放弃草稿。`);
    while (true) {
      const line = await readRawLine('多行 > ');
      if (line === null) {
        console.log('输入流已结束，未提交未完成的多行草稿。');
        return {eof: true, text: null};
      }
      const trimmed = line.trim();
      if (trimmed === '/cancel') {
        console.log('已放弃当前多行草稿，未发起任何请求。');
        return {eof: false, text: null};
      }
      if (trimmed === '/send' || (endMarker && trimmed === endMarker)) {
        const merged = buffer.join('\n').trim();
        if (!merged) {
          console.log('多行草稿为空，未发起任何请求。');
          return {eof: false, text: null};
        }
        return {eof: false, text: merged};
      }
      buffer.push(line);
    }
  }

  /** 在控制台内一键诊断当前配置文件指向的模型服务 */
  async function runConsoleTest() {
    let cfg = active;
    if (!cfg) {
      try {
        cfg = await readConfig();
      } catch (e) {
        if (e.code === 'ENOENT') {
          console.log('尚未配置转译模型，请先输入 /setup 配置本机模型。');
        } else {
          console.log(`无法读取配置文件 ${configPath}：${e.message}`);
        }
        return;
      }
    }
    let target = '';
    try {
      target = formatEndpointTarget(validate(cfg));
    } catch {
      target = formatEndpointTarget(cfg?.endpoint);
    }
    console.log(`正在诊断模型连接（模型 ${cfg?.model || '未填写'}，请求发往 ${target || '未配置'}）...`);
    const diag = await diagnoseConnection(cfg);
    console.log(formatDiagnosisReport(diag));
  }

  /** 处理单条已提交的完整原话（单行或多行合并结果） */
  async function submitPrompt(raw) {
    if (skip(raw)) {
      console.log(info.skipped);
      return;
    }
    if (!active) {
      console.log('\n请将以下内容复制给你信任的 AI。当前为手动模式，未调用任何模型。');
      console.log('请把下面的原话改写成可以直接交给助手的清晰指令。保留原意、限制和先后顺序，不补造背景或数值，不执行任务。只输出改写后的指令。');
      console.log('原话  ' + raw);
      return;
    }
    const {status, note} = await interpret(raw, {config: active});
    if (!note) {
      console.log(info[status] || `模型接口返回异常状态：${status}`);
      // 仅在连接/配置/超时等服务异常时提示恢复路径；语义拒绝属于安全拦截，原话可继续使用。
      if (!['unchanged', 'rejected', 'skipped'].includes(status)) {
        console.log('模型连接异常不影响继续输入：可直接重试、输入 /test 诊断连接，或输入 /manual 立即切回手动模式。');
      }
      return;
    }
    const f = JSON.parse(note.split('\n')[1]);
    console.log('\nAI 的理解\n' + f.可能的意图);
    if (f.原文限制) console.log('原文限制  ' + f.原文限制.join('、'));
    if (f.待核对) console.log('有待确认  ' + f.待核对);
  }

  try {
    console.log('\nIntent Bridge · 连续预览，不会向主助手提交主任务。');
    if (!offline) await load();
    help();
    while (true) {
      const promptTitle = active ? '\nAI 预览 | 请输入原话 > ' : '\n手动模式 | 请输入原话 > ';
      const raw = await ask(promptTitle);
      if (raw === null || ['/exit', '/quit', '退出'].includes(raw)) break;
      if (!raw) continue;
      if (raw === '/help') { help(); continue; }
      if (raw === '/manual') { active = undefined; activeTarget = ''; help(); continue; }
      if (raw === '/ai') { await load(); help(); continue; }
      if (raw === '/test' || raw === '/check') { await runConsoleTest(); continue; }

      if (raw === '/codex' || raw.startsWith('/codex ')) {
        if (typeof codex !== 'function') {
          console.log('当前入口未启用 Codex 项目向导，请在命令行运行 node run.mjs codex。');
          continue;
        }
        // 支持带引号的含空格路径参数拆分
        const rest = raw.slice('/codex'.length).trim();
        const tokens = [];
        const tokenRe = /"([^"]*)"|'([^']*)'|(\S+)/g;
        for (const m of rest.matchAll(tokenRe)) {
          tokens.push(m[1] ?? m[2] ?? m[3]);
        }
        try {
          await codex(tokens, async prompt => {
            const line = await ask(prompt);
            if (line === null || line === '/exit') return null;
            return line;
          });
        } catch (e) {
          console.log('Codex 向导未完成：' + e.message);
        }
        continue;
      }

      if (raw === '/key' || raw.startsWith('/key ')) {
        if (typeof key !== 'function') {
          console.log('当前入口未启用密钥管理，请在命令行运行 node run.mjs key [--clear]。');
          continue;
        }
        const keyTokens = raw.slice('/key'.length).trim().split(/\s+/).filter(Boolean);
        try {
          await key(keyTokens, async (prompt, opts) => {
            const line = opts?.secret ? await readRawLine(prompt, opts) : await ask(prompt, opts);
            if (line === null || line.trim() === '/exit') return null;
            return line;
          });
        } catch (e) {
          console.log('密钥操作未完成：' + e.message);
        }
        continue;
      }

      if (raw === '/setup') {
        try {
          const res = await setup(async (prompt, opts) => {
            const line = opts?.secret ? await readRawLine(prompt, opts) : await ask(prompt, opts);
            if (line === null || line.trim() === '/exit') return null;
            return line;
          });
          if (res?.changed) await prepare();
        } catch (e) {
          console.log('设置未完成。' + e.message);
        }
        await load();
        help();
        continue;
      }

      // 显式多行粘贴/整段提交入口：/paste、/multi、"""、<<<
      if (raw === '/paste' || raw === '/multi') {
        const res = await collectMultiLine(null);
        if (res.eof) break;
        if (res.text) await submitPrompt(res.text);
        continue;
      }
      if (raw.startsWith('"""')) {
        if (raw.length >= 6 && raw.endsWith('"""')) {
          const inlineText = raw.slice(3, -3).trim();
          if (inlineText) await submitPrompt(inlineText);
          continue;
        }
        const res = await collectMultiLine('"""', raw.slice(3));
        if (res.eof) break;
        if (res.text) await submitPrompt(res.text);
        continue;
      }
      if (raw.startsWith('<<<')) {
        if (raw.length >= 6 && raw.endsWith('>>>')) {
          const inlineText = raw.slice(3, -3).trim();
          if (inlineText) await submitPrompt(inlineText);
          continue;
        }
        const res = await collectMultiLine('>>>', raw.slice(3));
        if (res.eof) break;
        if (res.text) await submitPrompt(res.text);
        continue;
      }

      await submitPrompt(raw);
    }
  } finally {
    rl.close();
  }
  console.log('已退出 Intent Bridge 预览。若在命令行窗口中，后续输入将交给系统终端而非本插件。');
}
