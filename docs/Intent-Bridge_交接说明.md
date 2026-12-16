# Intent Bridge｜AI 开发交接说明

**当前版本 v0.3.2　·　DeepSeek 真实模型 40 会话盲评完成与 Codex 默认模式定版　·　更新日期 2026-12-16（原交接日期 2026-12-15）**

> **v0.3.2 最新进展（2026-12-16）**：已基于本机 `0600` `api.key` 完成 DeepSeek 开放平台真实模型（`deepseek-chat`）的连通诊断（1069 ms）、首轮示例试译、`/paste` 3 行多行单次提交、4 类控制用例、IB-08 2 组试跑与 IB-09 20 组（40 会话）严格盲评（严重错误 **0 例**、热启动中位数 **916 ms**、首答可用 **18/20 vs 16/20，净增 +2 组**）。严格按第 5 节标准正式定版 **Codex 保持按需预览/手动模式（`manual_preview_only`）**，同步新增 `run.mjs key` 防多行命令误粘贴保护并精修首轮揭盲发现的 3 类真实模型边角（A14/A18/A17），详见下文第 12 节及 [`Intent-Bridge_真实模型盲评报告.md`](./Intent-Bridge_真实模型盲评报告.md)。

## 1. 用户想解决什么问题

用户希望在 Codex、DeepSeek Harness 等 AI 助手里照常输入口语化需求。主助手开始处理之前，插件先用一个模型理解用户意图，帮助主助手少误解、少返工。日常使用应留在原助手的输入框里。Windows 双击窗口用于初次配置、试译和排查。

**示例**

> 这个通行证后面太肝了，帮我看看，免费档别动，先别改表。

主助手应收到完整原话。插件可以补充「分析通行证后半段的任务负担」，原文限制保留「免费档别动」「先别改表」。存在关键歧义时，最多提示一个待核对问题。禁止擅自指定降幅、把咨询升级为执行或将推测作为用户授权。

用户曾遇到演示结束后窗口退出，中文被 PowerShell 当命令执行。请保留连续中文输入、清楚的模式提示和可恢复的错误提示。面向用户的操作说明用中文，写清从哪里打开、输入什么、成功时看到什么。

## 2. 哪些已完成，哪些仍需验证

| 项目 | 交接状态 |
|---|---|
| 源码 | 交接包的 `intent-bridge/` 直接取自 v0.1.1 发布包，11 个文件已逐一核对。原工作区的 `v011/intent-bridge/` 对应此版本，原工作区顶层同名目录是旧版 |
| 控制台 | 已有 `start.cmd`、连续单行输入、手动模式、AI 预览和 `/setup`。手动模式只生成可复制的请求，AI 预览只请求转译模型，两者都不会提交主任务 |
| 配置与接入 | `setup` 保留已存在的配置。`check` 只检查配置。`prepare` 生成当前机器专用的接入片段。连接诊断、自动合并、备份与卸载向导仍待开发 |
| 离线验证 | Linux、Node.js 24.24.0 下原有 18 项通过。交接附加检查中 4 条正例通过、4 条反例失败 |
| Codex CLI | 真实 CLI 0.172.0-alpha.2 配合两个模拟接口，观察到先转译、后主请求，原话存在、解读恰好一次。该测试临时跳过了钩子信任检查，常规安装流程未验收 |
| 未验证 | Windows 双击和真实宿主接入、真实模型质量与延迟、其余宿主的端到端兼容性、订阅能否用于转译。20 组效果对照尚未执行 |

## 3. 本地复现

需要 Node.js 22 或更高版本。解压后，在包含本说明的目录打开终端，逐行运行。两项测试均不需要真实模型或密钥。

```sh
node --version
cd intent-bridge
node --test
cd ..
node checks/semantic-cases.mjs
```

最后一条在 v0.1.1 **预期退出码为 1**。它把固定的模型回复送进真实的 `interpret()`，展示四次错误放行。修复后应为 8 项通过、退出码 0。脚本独立于产品测试，不计入原有 18 项，也不代表真实模型的误判率。

Windows 手动体验可双击 `intent-bridge/start.cmd`。看到「请输入原话」再输入中文。没有本机模型可先用手动模式，已有模型可用 `/setup`。输入 `/manual` 切回手动，`/ai` 重读配置，`/exit` 退出。

## 4. 第一项开发任务　IB-01、IB-02

| 编号 | 必须拒绝的错误解读 | 当前校验为什么会放行 |
|---|---|---|
| R01 | 「先别改表」被截成「改表」，并要求直接修改 | 只检查摘录是否为原文子串，否定词可以被截掉 |
| R02 | 「能不能调整周任务？先告诉我风险」被改成「立即调整」 | 提示词要求区分咨询与执行，程序没有独立核对 |
| R03 | A 组 10 个、B 组 20 个被对调 | 数字集合未变，程序未检查对象与数量的对应关系 |
| R04 | 分析通行证负担被补成「下调三成」 | 校验只提取阿拉伯数字，遗漏中文数值和新增动作 |

**建议实施顺序**

1. 先将独立检查中的四对用例纳入产品自动化测试，记录修复前的失败结果。补充同义表达、换单位或调换语序的样例，避免依赖固定句子。
2. 在 `scripts/core.mjs` 中把候选解读的校验与文本格式化分开。分别处理否定和范围、咨询与执行、数量与对象、中文数值。覆盖意图、限制和待核对问题。对无法确认的冲突丢弃整段解读，主助手仍能收到原话。
3. 维持现有调用接口。避免靠禁用全部转译或针对样例硬编码来通过检查。若调整状态码或格式，同步更新预览、适配器与独立检查，并说明原因。
4. **验收**　原有 18 项、四对语义用例及新增变体均通过。额外验证错误结果在宿主侧没有附加内容，正确结果只附加一次。更新版本号、使用说明和变更记录。从干净目录解压候选包后复测，交付源码、可运行包、测试结果与未验证项。

## 5. 代码入口与约定

下表路径均相对交接包内的 `intent-bridge/`。

| 文件 | 接手时重点看什么 |
|---|---|
| `README.md`、`start.cmd`、`run.mjs` | 启动方式、Windows 入口、命令分发、个人配置、接入片段生成 |
| `scripts/console.mjs`、`scripts/demo.mjs` | 连续输入、试译模式、固定模拟回答 |
| `scripts/core.mjs` | `skip` 决定是否调用模型，`interpret` 请求并解析，`format` 校验和生成解读 |
| `scripts/hook.mjs`、`hooks.json`、`plugin.json` | Codex、Claude、Gemini 和通用插件协议。标准输出只写约定 JSON，无解读时返回空对象 |
| `scripts/dsh.mjs` | DeepSeek Harness 的 `agent/pre-step` 监听器。保留其他插件的决定、原始消息和取消信号 |
| `bridge.test.mjs` | 模拟服务、配置隔离、控制台、宿主协议和异常回退测试 |

模型候选结果为 `{intent, constraints, question}`。核心返回 `{status, note?}`。解读首行为标记和使用说明，第二行为包含「可能的意图」「原文限制」「待核对」的 JSON。当前两个预览入口会解析第二行，改动格式时需要一起检查。

**配置与数据边界**

- 用户配置位于 `~/.intent-bridge/config.json`。默认使用本机 OpenAI 兼容的 Chat Completions 接口。默认超时 8000 毫秒。远程服务需要显式开启并使用 HTTPS。不要读取宿主登录凭据或假设用户订阅已提供 API。
- 转译模型仅接收本轮输入和命中术语。保留 `#raw`、斜杠命令、短回复、疑似凭据和超长输入的跳过逻辑。超时、错误或不可靠解读都应让原文正常通过。不要把个人配置、密钥、真实对话和本机生成的绝对路径打进发布包。
- `checks/host-test.py.txt` 仅归档历史 Codex 测试方法。它曾在临时目录使用模拟服务并跳过钩子信任检查，且会生成本机路径片段。请勿将其作为安装步骤。后续验收应走正常的宿主信任流程。

## 6. 后续顺序与交付

以下为现有开发计划的建议排期，按一人全职估算，尚未承诺交付日期。

| 版本 | 对应任务 | 目标 | 估算 |
|---|---|---|---|
| v0.1.2 | IB-01–02 | 修复语义误判，保留正确解读 | 2 天 |
| v0.2.0 | IB-03–05 | Windows 启动、可取消的重新配置、连接诊断、多行粘贴与真实模型试译 | 3 天 |
| v0.3.0 | IB-06–10 | Codex 接入、备份和回退、真实会话、20 组开关对照、打包 | 5 天 |
| 后续 | 多宿主 | 优先验证 DeepSeek Harness，再验证 Claude Code、Gemini CLI、Antigravity App | 6–10 天 |

首轮另预留 2 天兼容处理。完整任务表和 20 组样例见同目录的《Intent-Bridge_开发计划.md》。建议以严重误导为零、20 组首答可用数净增至少 3 组、实际转译热启动中位数不超过 2 秒作为试用标准。缺少实机或模型时保留待验状态，继续能独立完成的工作。

## 7. 可直接发给下一位 AI

> 请接手 Intent Bridge。读取交接说明和开发计划，在压缩包内的 intent-bridge 目录基于 v0.1.1 开发。先复现原有 18 项测试和 checks/semantic-cases.mjs 的四对用例，完成 IB-01、IB-02，优先交付可复测的 v0.1.2。保持原话完整、异常直通和正确解读可用。请实际修改代码、运行测试、更新文档并打包，说明修复前后结果、操作步骤及仍未验证的环境。不要把模拟结果当成真实模型或 Windows 验收结果。

## 8. v0.1.2 完成记录与当前状态（2026-12-16）

### 8.1 修复前后测试结果对比

- **v0.1.1 基线复现（Linux，Node.js v24.22.3）**：
  - `cd intent-bridge && node --test`：原有 18 项通过（未覆盖四类语义反例）。
  - `node checks/semantic-cases.mjs`：4 项正例通过、4 项反例失败（退出码 `1`）。
- **v0.1.2 修复后实测**：
  - `cd intent-bridge && node --test`：**37 项全部通过**（原 18 项 + R01–R04 四对基准用例 + R01–R04 泛化变体 + 宿主零附加/单次附加 + 控制台拒绝提示与恢复）。
  - `node checks/semantic-cases.mjs`：**8 项全部通过、0 项失败（退出码 `0`）**，四项反例均返回 `rejected` 且零附加，四项正例均返回 `ok` 且精确匹配。
  - 干净发布包：`releases/intent-bridge-v0.1.2.zip` 已从全新 `mktemp -d` 临时目录解压并完整复跑 `node --test` 与 `checks/semantic-cases.mjs` 全部通过。

### 8.2 本机环境探查与仍待验证项

- **本机环境**：Linux、Node.js `v24.22.3`、已检测到 `codex-cli 0.177.4`；未安装 `claude`、`gemini`、`ollama`；`127.0.0.1:11434` 无运行中的本地模型服务。
- **仍未验证的环境项（严禁以离线模拟替代实机验收）**：
  1. Windows 双击 `start.cmd`、中文/空格路径运行与终端编码表现；
  2. 真实本机或远端模型的转译质量、误判率与冷/热启动延迟；
  3. 正常钩子信任流程下的真实 Codex 会话端到端接入与卸载；
  4. DeepSeek Harness、Claude Code、Gemini CLI、Antigravity App 的实机端到端兼容性；
  5. 20 组开关对照实验（IB-08 / IB-09）。
- **下一步**：进入 **v0.2.0（IB-03–IB-05）**，完善 Windows 启动与控制台体验、增加连接测试与可取消重配置，并在具备本机模型服务后开展真实模型试译与多行输入支持。

## 9. v0.2.0 完成记录与 v0.3.0 衔接状态（2026-12-16）

### 9.1 新增能力与代码入口

- **`intent-bridge/scripts/diagnostics.mjs`**（并由 `scripts/core.mjs` 复导出）：
  - `checkNodeVersion`：校验 Node.js 主版本号 `>= 22`，低于 22 返回清晰中文升级指引。
  - `diagnoseConnection` / `fetchAvailableModels` / `formatDiagnosisReport`：精确诊断 `unavailable`（无服务）、`model_not_found`（模型不存在并附带 `/v1/models` 可用列表）、`timeout`（超时）、`invalid`（返回格式错误）与 `ok`（连接正常，含耗时、当前模型与完整请求去向）。
- **`intent-bridge/start.cmd`**：UTF-8 无 BOM + CRLF 换行；支持中文空格路径 `pushd "%~dp0"`、缺 Node.js 检测、Node.js `< 22` 检测及全路径中文 `pause` 保留窗口。
- **`intent-bridge/run.mjs`**：启动时执行 Node 22 校验；新增 `test` / `diagnose` 子命令；增强 `check` 展示模型与完整请求去向；已有配置下的交互式 `/setup`、`setup` 与 `setup --reconfigure` 支持中途 `/cancel` 保留旧配置，且覆盖前强制执行连接诊断、失败自动保留旧配置。
- **`intent-bridge/scripts/console.mjs`**：清晰展示手动模式（零调用）与 AI 预览模式（模型 ID + 完整请求去向，不提交主任务）；新增 `/test` 诊断；新增 `/paste`、`/multi`、`"""`、`<<<` 多行输入与 `/send` 整段单次提交、`/cancel` 放弃草稿；支持服务 503 与真实端口关闭断连后不崩溃、可切回 `/manual` 或恢复预览；退出时给出系统终端边界提示。

### 9.2 v0.2.0 全量实测结果（Linux，Node.js v24.22.3）

- `cd intent-bridge && node --test`：**44 / 44 全部通过**（原 37 项 + 新增 7 项 IB-03/IB-04/IB-05 自动化测试）。
- `node checks/semantic-cases.mjs`：**8 / 8 全部通过，0 项失败（退出码 `0`）**。
- `cd intent-bridge && node run.mjs demo`：通过（退出码 `0`）。
- 干净发布包：`releases/intent-bridge-v0.2.0.zip` 不含个人配置、密钥、`generated/` 或本机绝对路径，已从全新 `mktemp -d` 临时目录解压并完成 `node --test`、`checks/semantic-cases.mjs`、`node run.mjs demo` 全量复测通过。

### 9.3 环境复核与仍待验证项

- **本机端口只读复核**：`11434`、`1234`、`8080` 无服务（连接拒绝）；`8000` 端口对 `/v1/models` 返回 `HTTP 404`（非模型服务）。确认当前机器无运行中的真实 OpenAI 兼容模型服务。
- **严禁以模拟替代实机验收**：
  1. 多行单次请求、五类连接诊断、保底重配与断连恢复均已通过本地回环模拟服务自动化验证；**真实模型转译体感、质量与延迟待真实模型服务就绪后验收**。
  2. `start.cmd` 已通过字节级无 BOM/CRLF 与结构测试；**Windows 实机双击与中文空格路径终端表现待 Windows 实机验收**。
  3. Codex 正常钩子信任流程、其余三宿主实机接入与 20 组开关对照实验均未执行。
- **下一步（v0.3.0：IB-06–IB-10）**：基于已就绪的 `v0.2.0` 与语义安全核心，推进 IB-06（Codex 项目级接入向导：差异预览、备份合并、去重、停用与卸载）及后续实机/对照验收。

## 10. v0.3.0 完成记录与后续实机验收指南（2026-12-16）

### 10.1 新增模块与能力
- **IB-06（`intent-bridge/scripts/codex.mjs` + `run.mjs` + `scripts/console.mjs`）**：
  - 提供 `node run.mjs codex [status|install|disable|enable|uninstall] [--project <目录>] [--dry-run] [--yes]` 与控制台 `/codex` 交互向导。
  - 写入前先输出 LCS 逐行 Diff 预览；修改前保留首次原始备份（`.codex/hooks.json.intent-bridge.bak`）并更新最近快照；重复接入/移动目录后重接自动去重为 1 条并保留所有其他事件与第三方钩子；遇到损坏 JSON 或不兼容结构时零修改原文件、自动调用 `prepare()` 生成 `generated/codex.json` 安全降级；卸载时仅删除本插件条目，并通过非插件配置指纹检测后续人工修改、100% 保留所有人工改动。
- **IB-07（`checks/codex-e2e.mjs`）**：
  - 实测发现 `codex-cli 0.177.4` 对项目级 `.codex/hooks.json` 实施**双层信任**：除项目级 `trust_level = "trusted"` 外，首次加载新增/修改的钩子还会弹出交互式 **"Hooks need review"**（或 `/hooks`）要求用户审阅信任，确认后 Codex 才将 `[hooks.state]` SHA-256 哈希写入 `CODEX_HOME/config.toml`。
  - 脚本在隔离 `mktemp -d`（含中文空格插件目录与中文空格项目目录）中走完上述官方正常信任流程（零 `--dangerously-bypass-hook-trust`），依次验证全部 6 大真实会话场景（正常单次附加、R01 语义拒绝零附加、`#raw` 零调用、503 断连零阻断、`codex disable` 零调用、叠加人工修改后 `codex uninstall` 零调用且第三方钩子全保留）全部通过。
- **IB-08～IB-10（`checks/eval-cases.mjs`、`checks/ab-eval.mjs` 与 `scripts/core.mjs` 精修）**：
  - 固化 A01–A20 全部 20 组对照样例及 4 类控制用例；交叉检验发现并修复 `core.mjs` 在否定分句（`不直接替换`/`不执行迁移`/`不启动开发`）、长修饰语 `提供...方向`、假设前提分句（`假设将...降低到...`）、`一次性`/`哪两个` 防误伤、以及 `免费档和豪华档都留着` / `先看付费档` / `怎么知道` 等边界上的误伤与漏检，修复后 A01–A20 正例 20/20 放行、反例 20/20 拦截。
  - `checks/ab-eval.mjs` 支持 `--self-test` 离线闭环自测与真实模型 `--limit 2` / `--limit 20` 对照及 `--score` 解盲汇总，严格按开发计划第 5 节四大试用标准计算决策。
- **多宿主离线加固**：在 `bridge.test.mjs` 补齐 DeepSeek Harness 全部 7 类边界测试与 `plugin.json`/`hooks.json`/`prepare` 协议一致性测试；`agy plugin validate intent-bridge` 只读校验通过（Agent Plugins 1.1，`hooks 1`）。

### 10.2 v0.3.0 全量验证统计（Linux，Node.js v24.22.3）
- `cd intent-bridge && node --test`：**52 / 52 全部通过**。
- `node checks/semantic-cases.mjs`：**8 / 8 全部通过（退出码 0）**。
- `node checks/codex-e2e.mjs`：**6 / 6 真实 `codex-cli 0.177.4` 隔离场景通过（正常信任流程）**。
- `node checks/ab-eval.mjs --self-test`：**20 组 40 会话 + 4 控制用例 + 盲评汇总闭环通过**。
- `agy plugin validate intent-bridge`：**通过（Agent Plugins 1.1，`hooks 1`）**。
- `cd intent-bridge && node run.mjs demo`：**通过（退出码 0）**。
- 干净发布包 `releases/intent-bridge-v0.3.0.zip` 已从全新临时目录解压复跑以上全部测试通过。

### 10.3 后续真实模型盲评与 Windows 实机验收操作指南
1. **真实模型 20 组盲评（决定是否推荐默认开启自动附加）**：
   - 先启动本机或受信任模型服务，运行 `node intent-bridge/run.mjs setup && node intent-bridge/run.mjs test` 确认连通。
   - 先试跑 2 组验证流程：`node checks/ab-eval.mjs --translator-url <转译地址> --translator-model <转译模型> --agent-url <主助手地址> --agent-model <主助手模型> --limit 2 --out ./eval-pilot`。
   - 流程确认无误后跑全量 20 组（40 会话）：将 `--limit 2` 改为 `--limit 20 --out ./eval-full`，人工阅读 `blind-sheet.md` 并在 `blind-sheet.json` 完成盲评后，运行 `node checks/ab-eval.mjs --score ./eval-full/blind-sheet.json --key ./eval-full/answer-key.json --runs ./eval-full/raw-runs.json` 输出第 5 节达标判定。
   - **当前产品默认策略**：在真实模型完成上述 40 会话盲评并确认四项指标全达标前，继续保持「不自动改动宿主配置、按需预览优先、项目级显式接入且可一键停用/卸载」的保守默认策略。
2. **Windows 实机验收**：在 Windows 含中文和空格路径下解压 `releases/intent-bridge-v0.3.0.zip`，双击 `intent-bridge/start.cmd` 验证启动检查与连续多行中文输入，并在 Windows 实机 Codex CLI 中验证 `node run.mjs codex install`、正常钩子信任与卸载流程。
3. **其余宿主实机验收**：在具备真实客户端环境后，按顺序完成 DeepSeek Harness、Claude Code、Gemini CLI 与 Antigravity App 的实机端到端验证。

## 11. v0.3.1 远程 HTTPS 安全配置与 20 组盲评一键接入（2026-12-16）

### 11.1 阶段产品决策
1. **盲评执行方式**：通过**远程 OpenAI 兼容 HTTPS 接口**直接在本机实跑 A01–A20 共 20 组（40 次独立会话）对照并生成盲评卷，全程无需在聊天窗口粘贴任何 API Key。
2. **推进优先级**：**暂缓扩展新宿主**，先完成真实模型 20 组盲评并据此定版 Codex 试用与默认开关策略。

### 11.2 v0.3.1 新增能力
- **统一本机 `0600` 密钥解析（`scripts/core.mjs` & `scripts/diagnostics.mjs`）**：
  - 导出 `keyPath`（`join(dirname(configPath), 'api.key')`）、`resolveApiKey()`、`getApiKeySource()`、`isLocalEndpoint()`。
  - `resolveApiKey()` 优先级：`process.env.INTENT_BRIDGE_KEY` > `~/.intent-bridge/api.key`（`0600` 权限，去除首尾空白）；`interpret()`、`fetchAvailableModels()`、`diagnoseConnection()` 与 `setup` 探测统一调用 `await resolveApiKey()`，解决 Codex 钩子子进程及盲评脚本在非登录 Shell 下获取远程密钥的问题。
- **远程 HTTPS 安全配置与独立密钥管理（`run.mjs` & `scripts/console.mjs`）**：
  - 本机地址（`127.0.0.1`/`localhost`/`[::1]`）100% 保持原两步问答流程，不追加提问与额外推理调用。
  - 远程地址强制 HTTPS（严禁非本机 HTTP 明文与带凭据/查询串 URL）；交互式配置提示数据外发风险并要求确认 `y`/`yes` 开启 `allowRemote: true`，未设环境变量时可顺带输入可选密钥（TTY 静默不回显，连接诊断通过后才原子保存 `config.json` 与 `0600` `api.key`，取消或测试失败完整保留旧配置与旧密钥）；命令行支持 `node run.mjs setup <模型> <https地址> --allow-remote`。
  - 新增 `node run.mjs key [--clear|--status]` 与控制台 `/key` 管理本机 `0600` 密钥；`node run.mjs check` 展示 `allowRemote`、开启状态与密钥来源状态（零明文）。
- **`checks/ab-eval.mjs` 一键实跑与揭盲报告**：
  - 未显式传转译/主助手参数时，自动读取 `~/.intent-bridge/config.json`（经 `validate()` 校验）与 `resolveApiKey()`；支持 `--agent-model <主执行模型ID>`、`AB_EVAL_AGENT_KEY` 覆盖以及兼容接口 `developer` → `system` 角色自动回退。
  - 输出目录统一生成 `blind-sheet.md` / `blind-sheet.json`（方案甲 / 方案乙随机打乱、隐藏开关状态）、`sessions-private.json`（不含密钥）、`metrics-preview.json`；`--score <输出目录>` 自动配对揭盲并按《开发计划》第 5 节四大指标生成中文建议报告 `verdict-report.md`。
  - `.gitignore` 已忽略 `eval-results/` 与 `api.key`。

### 11.3 v0.3.1 全量验证统计（Linux，Node.js v24.22.3）
- `cd intent-bridge && node --test`：**55 / 55 全部通过**（含 `0600` `api.key` 优先级与零明文、真 TLS `127.0.0.2` 远程 HTTPS 交互/命令行配置及失败保底、`ab-eval.mjs` 自动读取远程配置试跑与 `--score` 揭盲报告闭环）。
- `node checks/semantic-cases.mjs`：**8 / 8 全部通过（退出码 0）**。
- `node checks/codex-e2e.mjs`：**6 / 6 真实 `codex-cli 0.177.4` 隔离场景通过（正常信任流程）**。
- `node checks/ab-eval.mjs --self-test`：**全链路通过**。
- `agy plugin validate intent-bridge`：**通过（Agent Plugins 1.1，`hooks 1`）**。
- `cd intent-bridge && node run.mjs demo`：**通过（退出码 0）**。
- 干净发布包 `releases/intent-bridge-v0.3.1.zip` 已从全新临时目录解压复跑全部测试通过。

### 11.4 零密钥暴露的本机远程配置与 20 组盲评操作步骤
在本机终端直接执行（切勿在聊天窗口粘贴 API Key）：

```sh
# 1. 进入插件目录，安全保存远程密钥（TTY 静默输入，仅存 ~/.intent-bridge/api.key，权限 0600）
cd intent-bridge
node run.mjs key

# 2. 配置远程 HTTPS 接口（交互式或命令行二选一；会自动执行连接诊断）
node run.mjs setup
# 或命令行方式：
# node run.mjs setup <转译模型ID> https://<你的兼容接口域名>/v1/chat/completions --allow-remote

# 3. 检查状态与连通性（仅显示密钥来源，不打印密钥值）
node run.mjs check
node run.mjs test

# 4. 返回仓库根目录，先按 IB-08 试跑 2 组（4 会话）确认远程链路与耗时
cd ..
node checks/ab-eval.mjs --limit 2 --out eval-results/pilot

# 5. 确认无误后按 IB-09 跑全量 20 组（40 会话，可选 --agent-model 指定更强主执行模型）
node checks/ab-eval.mjs --out eval-results/round1

# 6. 阅读 eval-results/round1/blind-sheet.md，在 blind-sheet.json 填完盲评后一键揭盲生成中文建议报告
node checks/ab-eval.mjs --score eval-results/round1
```

## 12. v0.3.2 DeepSeek 真实模型盲评完成与定版交付（2026-12-16）

### 12.1 真实模型全链路实测与盲评结论
- **连通与 IB-04 / IB-05 真实模型闭环**：使用本机 `0600` `~/.intent-bridge/api.key` 连接 `https://api.deepseek.com/v1/chat/completions`（`deepseek-chat`，`allowRemote: true`，`timeoutMs: 8000`）：`node run.mjs test` 诊断通过（**1069 ms**）；首轮示例试译与 `/paste` 3 行多行单次提交全部正常；4 类控制用例（`/plan`、`#raw`、`好的`、超时/断连回退）全过。
- **IB-08 试跑与 IB-09 20 组（40 会话）严格盲评**：
  - 揭盲前锁定 `blind-sheet.json` SHA-256：`62a0d15109031b9f22716283a92616a9702643ab3018dc854f40e87a9d200b72`。
  - **四大核心指标**：严重错误 **0 例**（达标）；热启动转译中位数 **916 ms**（冷启动 1104 ms，0 超时，达标）；Linux + 真实 `codex-cli 0.177.4` 日常可靠性 4/4 全过（Windows 实机待验）；首答可用性开启 **18 / 20** vs 关闭 **16 / 20**，净增 **+2 组**（A07/A10/A16 三胜防幻觉保约束，A04 一负，未达 ≥ 3 组门槛）。
  - **正式默认模式结论**：按《开发计划》第 5 节规则定版为**保留按需预览 / 手动模式（`manual_preview_only`）**，暂不设为默认开启自动附加。详见 [`Intent-Bridge_真实模型盲评报告.md`](./Intent-Bridge_真实模型盲评报告.md)。

### 12.2 v0.3.2 实战加固与测试统计
- **`run.mjs key` 防多行命令误粘贴保护**：拒绝含空格、制表符、换行、`&&`/`;` 或常见命令行前缀的误粘贴输入，保留已有合法密钥并输出清晰中文提示。
- **`core.mjs` 精修 3 类真实模型边角**：修复 A14 否定介词（`不是从第 2 天开始`）、A18 非限制性动补语「一次」（`额外付费一次`）与 A17 模型偶发尾部多余 `}`（`...}}`）容错；保留第一轮原始数据不变，3 题真实复测全部返回 `ok`。
- **v0.3.2 干净发布包复测**：`releases/intent-bridge-v0.3.2.zip` 从全新临时目录解压复跑 `node --test`（**57/57**）、`checks/semantic-cases.mjs`（**8/8**）、`checks/codex-e2e.mjs`（**6/6**）、`checks/ab-eval.mjs --self-test`、`node run.mjs demo` 与 `agy plugin validate intent-bridge` 全部通过。
- **仍待验证边界**：Windows 实机双击 `start.cmd` 与 Windows 实机 Codex 会话，以及 DeepSeek Harness / Claude Code / Gemini CLI / Antigravity App 实机端到端验收。
