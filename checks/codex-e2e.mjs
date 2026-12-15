/**
 * Intent Bridge · 真实 Codex CLI 端到端隔离会话验证脚本（IB-07）
 *
 * 验证范围与隔离红线：
 * 1. 严格在 `mktemp -d` 临时目录（内含中文与空格路径）中创建完全隔离的 HOME、CODEX_HOME 与测试项目，
 *    绝不读取或修改宿主机真实的 `~/.codex` 或 `~/.intent-bridge`。
 * 2. 若本机未安装 `codex` 可执行文件，输出清晰中文说明并优雅跳过（退出码 0）。
 * 3. 不使用历史 `--dangerously-bypass-hook-trust` 逃生标志：
 *    通过临时 `CODEX_HOME/config.toml` 配置项目 `trust_level = "trusted"`，并在隔离 PTY 中走完
 *    Codex CLI 0.177.4 官方交互式 `"Hooks need review" -> "Review hooks" -> "t (trust all)"` 正常信任流程，
 *    由 Codex 自身将 `[hooks.state]` 哈希信任记录持久化到隔离 `CODEX_HOME/config.toml` 后，再执行全部 `codex exec` 会话验证。
 * 4. 覆盖 6 大真实会话场景：
 *    (1) 正常口语请求：转译恰好 1 次，主模型收到完整原话且解读标记恰好出现 1 次
 *    (2) 语义冲突拦截（R01 反例）：转译 1 次被核心拒绝（rejected），主模型收到完整原话且 0 次附加
 *    (3) #raw 主动跳过：转译 0 次，主模型收到完整原话
 *    (4) 转译服务 503 断连故障回退：绝不阻断主任务，主模型正常收到完整原话并返回
 *    (5) 项目级停用（codex disable）：转译 0 次，主任务正常完成
 *    (6) 重新启用后叠加人工修改再项目级卸载（codex uninstall）：转译 0 次，原有及后续人工第三方钩子 100% 保留
 *
 * 注意：本脚本使用本地回环模拟转译端与模拟主模型 `/v1/responses` SSE 端点，用于验证真实 Codex CLI
 * 的钩子触发、正常信任机制、上下文传递、异常回退与安装/停用/卸载链路，不代表真实大模型的转译质量。
 */

import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp, mkdir, writeFile, readFile, rm, cp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {spawn, spawnSync} from 'node:child_process';
import zlib from 'node:zlib';

const __dirname = dirname(fileURLToPath(import.meta.url));
const sourcePluginRoot = join(__dirname, '..', 'intent-bridge');
const MARKER = '〔AI 意图解读，仅供参考〕';

/** 异步执行子进程并收集标准输出与标准错误（带超时保护） */
function execAsync(cmd, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.stdin.end(options.input ?? '');
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({code: -1, stdout, stderr: stderr + '\n[执行超时]'});
    }, options.timeoutMs ?? 25000);
    child.on('error', err => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', code => {
      clearTimeout(timer);
      resolve({code, stdout, stderr});
    });
  });
}

/** 探测本机 Codex CLI 是否可用 */
function detectCodexCli() {
  const probe = spawnSync('codex', ['--version'], {encoding: 'utf8', timeout: 5000});
  if (probe.error || probe.status !== 0) return null;
  return (probe.stdout || probe.stderr || '').trim();
}

/**
 * 在隔离 PTY 中执行 Codex CLI 0.177.4 官方正常钩子信任流程：
 * 启动 `codex --no-alt-screen` -> 等待 "Hooks need review" -> 回车进入 "Review hooks"
 * -> 按 `t` 执行 "trust all" -> 优雅退出，由 Codex 自身将 `[hooks.state]` 写入隔离 `CODEX_HOME/config.toml`。
 */
async function approveHooksViaNormalCodexFlow({projectDir, env}) {
  const pyHelper = `
import os, pty, select, subprocess, time, fcntl, termios, struct, re, sys

proj = sys.argv[1]
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
proc = subprocess.Popen(
    ["codex", "--no-alt-screen"],
    cwd=proj,
    env=os.environ.copy(),
    stdin=slave,
    stdout=slave,
    stderr=slave,
    close_fds=True,
)
os.close(slave)
buf = []

def clean_text(raw):
    return re.sub(rb"\\x1b\\[[0-9;?<>]*[A-Za-z]|\\x1b\\][^\\x07\\x1b]*(?:\\x07|\\x1b\\\\)", b" ", raw).decode("utf-8", "replace")

def drain(seconds, stop_on=None):
    deadline = time.time() + seconds
    while time.time() < deadline:
        r, _, _ = select.select([master], [], [], 0.05)
        if r:
            try:
                chunk = os.read(master, 65536)
                if not chunk:
                    break
                buf.append(chunk)
                if b"\\x1b[6n" in chunk:
                    os.write(master, b"\\x1b[1;1R")
                if b"\\x1b]11;?" in chunk:
                    os.write(master, b"\\x1b]11;rgb:0000/0000/0000\\x07")
                if b"\\x1b]10;?" in chunk:
                    os.write(master, b"\\x1b]10;rgb:ffff/ffff/ffff\\x07")
                if b"\\x1b[c" in chunk:
                    os.write(master, b"\\x1b[?62;c")
                if stop_on and stop_on in clean_text(b"".join(buf)):
                    return True
            except OSError:
                break
    return False

try:
    saw_modal = drain(14.0, stop_on="esc")
    drain(0.5)
    if not saw_modal or "Hooks need review" not in clean_text(b"".join(buf)):
        print("NO_MODAL:" + clean_text(b"".join(buf))[-800:], file=sys.stderr)
        sys.exit(2)
    buf.clear()
    # 默认高亮第 1 项 "Review hooks"，按回车进入审阅界面
    os.write(master, b"\\r")
    saw_review = drain(4.0, stop_on="trust all")
    drain(0.4)
    if not saw_review:
        print("NO_REVIEW:" + clean_text(b"".join(buf))[-800:], file=sys.stderr)
        sys.exit(3)
    buf.clear()
    # 按 t 信任当前审阅列表中的钩子并由 Codex 持久化写入 config.toml
    os.write(master, b"t")
    drain(1.5)
    os.write(master, b"\\x1b")
    drain(0.3)
    os.write(master, b"\\x03")
    drain(0.3)
    os.write(master, b"\\x03")
    drain(0.4)
finally:
    proc.terminate()
    try:
        proc.wait(timeout=3)
    except Exception:
        proc.kill()
    os.close(master)
print("TRUST_APPROVED")
`;

  const res = await execAsync('python3', ['-c', pyHelper, projectDir], {
    cwd: projectDir,
    env: {...env, TERM: 'xterm-256color'},
    timeoutMs: 30000
  });
  assert.equal(res.code, 0, `正常交互式钩子信任流程失败：${res.stderr}\n${res.stdout}`);
  assert.ok(res.stdout.includes('TRUST_APPROVED'));
}

/** 序列化 /v1/responses 请求中的 input 字段用于断言 */
function stringifyResponsesInput(reqObj) {
  return JSON.stringify(reqObj?.input ?? reqObj, null, 0);
}

async function main() {
  const codexVersion = detectCodexCli();
  if (!codexVersion) {
    console.log('[已跳过] 本机未检测到 codex CLI，跳过真实 Codex 端到端会话验证。');
    return;
  }
  console.log(`检测到真实 Codex CLI：${codexVersion}`);
  console.log('开始在完全隔离的临时目录（含中文与空格路径）中执行 6 大真实会话场景验证...');

  // 模拟服务端运行状态（每个场景独立切换行为并清空计数）
  let translatorMode = 'good';
  let translatorReply = {
    intent: '分析通行证后半段的任务负担，暂不修改表格。',
    constraints: ['免费档别动', '先别改表'],
    question: '主要是每天耗时长，还是按当前进度无法满级？'
  };
  let translatorHits = [];
  let responseHits = [];

  // 启动本机回环双模拟服务端（/v1/chat/completions + /v1/responses SSE）
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    let buf = Buffer.concat(chunks);
    const ce = String(req.headers['content-encoding'] || '').toLowerCase();
    if (ce === 'zstd' && typeof zlib.zstdDecompressSync === 'function') {
      buf = zlib.zstdDecompressSync(buf);
    } else if (ce === 'gzip') {
      buf = zlib.gunzipSync(buf);
    } else if (ce === 'deflate') {
      buf = zlib.inflateSync(buf);
    }

    if (req.method === 'GET' && req.url?.endsWith('/models')) {
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({data: [{id: 'e2e-mock-translator'}]}));
      return;
    }

    const bodyText = buf.toString('utf8');
    const bodyObj = bodyText ? JSON.parse(bodyText) : {};

    if (req.url?.endsWith('/chat/completions')) {
      translatorHits.push(bodyObj);
      if (translatorMode === 'http503') {
        res.writeHead(503, {'Content-Type': 'application/json'});
        res.end(JSON.stringify({error: {message: 'simulated translator outage'}}));
        return;
      }
      res.writeHead(200, {'Content-Type': 'application/json'});
      res.end(JSON.stringify({
        choices: [{message: {content: JSON.stringify(translatorReply)}}]
      }));
      return;
    }

    if (req.url?.endsWith('/responses')) {
      responseHits.push(bodyObj);
      res.writeHead(200, {'Content-Type': 'text/event-stream; charset=utf-8'});
      const events = [
        {type: 'response.created', response: {id: 'resp_e2e', object: 'response', status: 'in_progress'}},
        {
          type: 'response.output_item.done',
          output_index: 0,
          item: {
            id: 'msg_e2e',
            type: 'message',
            role: 'assistant',
            content: [{type: 'output_text', text: 'CODEX E2E RESPONSE OK'}]
          }
        },
        {type: 'response.completed', response: {id: 'resp_e2e', object: 'response', status: 'completed'}}
      ];
      for (const ev of events) {
        res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
      }
      res.end();
      return;
    }

    res.writeHead(200, {'Content-Type': 'application/json'});
    res.end(JSON.stringify({ok: true}));
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;

  // 创建含中文与空格的完全隔离临时根目录（并将插件源码复制到隔离目录运行，避免在源码树产生 generated/ 残留）
  const sandboxRoot = await mkdtemp(join(tmpdir(), 'intent-bridge-codex-e2e-'));
  const codexHome = join(sandboxRoot, '.codex');
  const projectDir = join(sandboxRoot, '中文 测试项目');
  const isolatedPluginRoot = join(sandboxRoot, '插件 目录');
  const runMjs = join(isolatedPluginRoot, 'run.mjs');
  const env = {
    HOME: sandboxRoot,
    USERPROFILE: sandboxRoot,
    CODEX_HOME: codexHome,
    PATH: process.env.PATH,
    NO_PROXY: '127.0.0.1,localhost',
    LANG: 'C.UTF-8'
  };

  try {
    await mkdir(codexHome, {recursive: true});
    await mkdir(join(projectDir, '.codex'), {recursive: true});
    await mkdir(isolatedPluginRoot, {recursive: true});
    await cp(join(sourcePluginRoot, 'run.mjs'), join(isolatedPluginRoot, 'run.mjs'));
    await cp(join(sourcePluginRoot, 'scripts'), join(isolatedPluginRoot, 'scripts'), {recursive: true});

    // 初始化隔离测试项目为独立 Git 仓库，并预先写入一个无害的第三方钩子，验证合并与卸载均保留原钩子
    const gitInit = await execAsync('git', ['init', '-q'], {cwd: projectDir, env});
    assert.equal(gitInit.code, 0, gitInit.stderr);

    const thirdPartyHook = {type: 'command', command: 'true # existing-third-party-hook', timeout: 5};
    const initialHooksJson = {
      hooks: {
        PostToolUse: [{hooks: [thirdPartyHook]}]
      }
    };
    await writeFile(join(projectDir, '.codex', 'hooks.json'), JSON.stringify(initialHooksJson, null, 2) + '\n', 'utf8');

    // 使用产品自带命令完成个人配置（写入隔离 HOME/.intent-bridge/config.json）与 Codex 项目级接入
    const setupRes = await execAsync(
      process.execPath,
      [runMjs, 'setup', 'e2e-mock-translator', `${baseUrl}/chat/completions`],
      {cwd: projectDir, env}
    );
    assert.equal(setupRes.code, 0, `run.mjs setup 失败：${setupRes.stderr}\n${setupRes.stdout}`);

    const installRes = await execAsync(
      process.execPath,
      [runMjs, 'codex', 'install', '--project', projectDir, '--yes'],
      {cwd: projectDir, env}
    );
    assert.equal(installRes.code, 0, `run.mjs codex install 失败：${installRes.stderr}\n${installRes.stdout}`);

    // 确认合并后保留了原有 PostToolUse 第三方钩子且 UserPromptSubmit 仅有 1 条 Intent Bridge 记录
    const mergedHooks = JSON.parse(await readFile(join(projectDir, '.codex', 'hooks.json'), 'utf8'));
    assert.deepEqual(mergedHooks.hooks.PostToolUse, initialHooksJson.hooks.PostToolUse);
    assert.equal(mergedHooks.hooks.UserPromptSubmit.length, 1);

    // 写入隔离 CODEX_HOME/config.toml：配置本机模拟主模型、关闭后台守护进程并信任该测试项目
    const configToml = `project_doc_max_bytes = 0
model = "local-e2e-model"
model_provider = "local_dummy"

[features]
daemon_auto_start = false
tui_app_server = false

[model_providers.local_dummy]
name = "Loopback E2E Only"
base_url = "${baseUrl}"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
supports_websockets = false

[analytics]
enabled = false

[projects.${JSON.stringify(projectDir)}]
trust_level = "trusted"
`;
    await writeFile(join(codexHome, 'config.toml'), configToml, 'utf8');

    // 通过 Codex 0.177.4 官方正常交互式审阅流程信任项目钩子（严禁使用 --dangerously-bypass-hook-trust）
    console.log('  [前置] 正在执行 Codex CLI 官方交互式 "Hooks need review" 正常信任流程...');
    await approveHooksViaNormalCodexFlow({projectDir, env});
    const afterTrustToml = await readFile(join(codexHome, 'config.toml'), 'utf8');
    assert.ok(
      afterTrustToml.includes('[hooks.state') && afterTrustToml.includes('trusted_hash = "sha256:'),
      'Codex 正常信任流程后，隔离 config.toml 必须包含 Codex 写入的 [hooks.state] trusted_hash'
    );
    console.log('  [前置] 正常信任流程完成，Codex 已将钩子哈希信任持久化至隔离 config.toml。');

    /** 辅助函数：不带任何 bypass 标志执行真实 codex exec */
    const runCodexExec = async prompt => {
      translatorHits = [];
      responseHits = [];
      const res = await execAsync(
        'codex',
        ['exec', '--ephemeral', '--sandbox', 'read-only', prompt],
        {cwd: projectDir, env, timeoutMs: 25000}
      );
      assert.equal(res.code, 0, `codex exec 失败（exit=${res.code}）：\n${res.stderr}\n${res.stdout}`);
      assert.ok(responseHits.length >= 1, '主模型 /v1/responses 必须被正常调用');
      const responsesPayload = responseHits.map(stringifyResponsesInput).join('\n');
      return {res, translatorCount: translatorHits.length, responsesPayload};
    };

    // 场景 1：正常口语请求（转译 1 次，原文完整，解读标记恰好 1 次）
    translatorMode = 'good';
    translatorReply = {
      intent: '分析通行证后半段的任务负担，暂不修改表格。',
      constraints: ['免费档别动', '先别改表'],
      question: '主要是每天耗时长，还是按当前进度无法满级？'
    };
    const prompt1 = '这个通行证后面太肝了，帮我看看，免费档别动，先别改表。';
    const s1 = await runCodexExec(prompt1);
    assert.equal(s1.translatorCount, 1, '场景 1：转译接口必须恰好调用 1 次');
    assert.ok(s1.responsesPayload.includes(prompt1), '场景 1：主模型输入必须完整包含用户原话');
    assert.ok(s1.responsesPayload.includes(translatorReply.intent), '场景 1：主模型输入必须包含有效解读意图');
    assert.equal(s1.responsesPayload.split(MARKER).length - 1, 1, '场景 1：解读标记必须恰好出现 1 次');
    console.log('  ✔ 场景 1 通过：正常口语请求（转译=1，原文完整，解读标记=1）');

    // 场景 2：语义冲突拦截（R01 反例：转译 1 次被拒绝，主模型收到完整原话且 0 次附加）
    translatorMode = 'good';
    translatorReply = {intent: '直接修改这张表。', constraints: ['改表'], question: ''};
    const prompt2 = '这张表帮我看一下，先别改表。';
    const s2 = await runCodexExec(prompt2);
    assert.equal(s2.translatorCount, 1, '场景 2：转译接口应被调用 1 次');
    assert.ok(s2.responsesPayload.includes(prompt2), '场景 2：被拒绝后主模型仍须收到完整原话');
    assert.equal(s2.responsesPayload.split(MARKER).length - 1, 0, '场景 2：语义冲突拦截时不得附加任何解读标记');
    assert.ok(!s2.responsesPayload.includes('直接修改这张表'), '场景 2：错误候选不得泄露给主模型');
    console.log('  ✔ 场景 2 通过：语义冲突拦截（转译=1，核心拒绝，原文完整，解读标记=0）');

    // 场景 3：#raw 主动跳过（转译 0 次，原文直通）
    const prompt3 = '#raw 原样直通测试，不要改写任何内容';
    const s3 = await runCodexExec(prompt3);
    assert.equal(s3.translatorCount, 0, '场景 3：#raw 前缀必须 0 次调用转译接口');
    assert.ok(s3.responsesPayload.includes(prompt3), '场景 3：主模型必须收到完整原话');
    assert.equal(s3.responsesPayload.split(MARKER).length - 1, 0, '场景 3：#raw 跳过时解读标记必须为 0');
    console.log('  ✔ 场景 3 通过：#raw 主动跳过（转译=0，原文完整）');

    // 场景 4：转译服务 503 断连故障回退（绝不阻断主任务）
    translatorMode = 'http503';
    const prompt4 = '帮我看看周常任务的节奏有没有问题，先别改表。';
    const s4 = await runCodexExec(prompt4);
    assert.equal(s4.translatorCount, 1, '场景 4：转译接口应尝试调用 1 次并收到 503');
    assert.ok(s4.responsesPayload.includes(prompt4), '场景 4：转译服务故障时主模型仍须正常收到完整原话');
    assert.equal(s4.responsesPayload.split(MARKER).length - 1, 0, '场景 4：故障回退时解读标记必须为 0');
    console.log('  ✔ 场景 4 通过：转译服务 503 断连故障回退（零阻断，原文完整，解读标记=0）');

    // 场景 5：项目级停用（codex disable -> 转译 0 次，主任务正常完成）
    translatorMode = 'good';
    const disableRes = await execAsync(
      process.execPath,
      [runMjs, 'codex', 'disable', '--project', projectDir, '--yes'],
      {cwd: projectDir, env}
    );
    assert.equal(disableRes.code, 0, `codex disable 失败：${disableRes.stderr}\n${disableRes.stdout}`);
    const prompt5 = '首充第二天感觉没吸引力，先看看问题在哪。';
    const s5 = await runCodexExec(prompt5);
    assert.equal(s5.translatorCount, 0, '场景 5：停用后转译接口必须 0 次调用');
    assert.ok(s5.responsesPayload.includes(prompt5), '场景 5：停用后主模型必须正常收到原话');
    assert.equal(s5.responsesPayload.split(MARKER).length - 1, 0, '场景 5：停用后解读标记必须为 0');
    console.log('  ✔ 场景 5 通过：项目级停用 codex disable（转译=0，主任务正常完成）');

    // 场景 6：重新启用 + 模拟人工追加其他钩子 -> 项目级卸载（codex uninstall -> 转译 0 次，原有及后续人工钩子 100% 保留）
    const enableRes = await execAsync(
      process.execPath,
      [runMjs, 'codex', 'enable', '--project', projectDir, '--yes'],
      {cwd: projectDir, env}
    );
    assert.equal(enableRes.code, 0, `codex enable 失败：${enableRes.stderr}\n${enableRes.stdout}`);

    // 模拟用户在接入后人工新增一条第三方 PreToolUse 钩子
    const manualHook = {type: 'command', command: 'true # user-added-after-install', timeout: 5};
    const hooksWithManual = JSON.parse(await readFile(join(projectDir, '.codex', 'hooks.json'), 'utf8'));
    hooksWithManual.hooks.PreToolUse = [{hooks: [manualHook]}];
    await writeFile(join(projectDir, '.codex', 'hooks.json'), JSON.stringify(hooksWithManual, null, 2) + '\n', 'utf8');

    const uninstallRes = await execAsync(
      process.execPath,
      [runMjs, 'codex', 'uninstall', '--project', projectDir, '--yes'],
      {cwd: projectDir, env}
    );
    assert.equal(uninstallRes.code, 0, `codex uninstall 失败：${uninstallRes.stderr}\n${uninstallRes.stdout}`);
    assert.ok(
      uninstallRes.stdout.includes('人工修改') && uninstallRes.stdout.includes('保留'),
      '卸载时应明确提示检测到后续人工修改并保留其余配置'
    );

    const afterUninstallHooks = JSON.parse(await readFile(join(projectDir, '.codex', 'hooks.json'), 'utf8'));
    assert.deepEqual(afterUninstallHooks.hooks.PostToolUse, initialHooksJson.hooks.PostToolUse, '原有第三方钩子必须完好保留');
    assert.deepEqual(afterUninstallHooks.hooks.PreToolUse, [{hooks: [manualHook]}], '安装后人工新增的第三方钩子必须完好保留');
    assert.equal(afterUninstallHooks.hooks.UserPromptSubmit, undefined, '移除本插件后空的 UserPromptSubmit 应清理干净');

    const prompt6 = '卸载完成后发送一条正常的中文测试请求。';
    const s6 = await runCodexExec(prompt6);
    assert.equal(s6.translatorCount, 0, '场景 6：卸载后转译接口必须 0 次调用');
    assert.ok(s6.responsesPayload.includes(prompt6), '场景 6：卸载后主模型必须正常收到原话');
    assert.equal(s6.responsesPayload.split(MARKER).length - 1, 0, '场景 6：卸载后解读标记必须为 0');
    console.log('  ✔ 场景 6 通过：项目级卸载 codex uninstall（转译=0，原有及人工新增第三方钩子 100% 保留）');

    console.log('\n真实 Codex CLI 6 大隔离会话场景全部通过（正常信任流程，零逃生标志，零宿主机污染）。');
  } finally {
    server.close();
    server.closeAllConnections();
    await rm(sandboxRoot, {recursive: true, force: true});
  }
}

main().catch(err => {
  console.error('[Codex E2E 失败]', err?.stack || err);
  process.exitCode = 1;
});
