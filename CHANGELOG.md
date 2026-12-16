# Intent Bridge 变更记录（CHANGELOG）

## [v0.3.2] - 2026-12-16

完成 **DeepSeek 开放平台真实模型（`deepseek-chat`）** 全链路验证（IB-04 连通诊断、IB-05 多行 `/paste` 真实试译与 4 控制用例、IB-08 2 组试跑、IB-09 20 组共 40 次独立会话严格盲评与 IB-10 定版交付），并依据真实模型反馈加固密钥防误粘贴保护与 3 类核心解析/校验边角。

### 新增与加固
- **`run.mjs key` / `setup` / 控制台 `/key` 防多行命令误粘贴保护**（`intent-bridge/run.mjs`、`scripts/console.mjs`）：
  - 新增 `validateApiKeyInput()` 校验待保存密钥：当输入包含任意空白字符（空格、制表符、换行）、命令连接符（`&&` / `;` / `||`）或以常见命令词（`node`、`npm`、`cd` 等独立词或后接分隔符）开头时，拒绝写入 `api.key` 并保留已有密钥，输出清晰中文提示「检测到输入包含空格或命令行文本，疑似多行命令粘贴串行。请单独运行 node run.mjs key，出现 > 后再粘贴纯密钥」。
- **正式脱敏盲评报告与 Codex 默认模式正式定版**（`docs/Intent-Bridge_真实模型盲评报告.md`）：
  - 基于 `deepseek-chat`（`https://api.deepseek.com/v1/chat/completions`）完成 A01–A20 共 20 组（40 会话）先盲评后揭盲评测（揭盲前 `blind-sheet.json` SHA-256：`62a0d15109031b9f22716283a92616a9702643ab3018dc854f40e87a9d200b72`）：
    - 严重错误：**0 例**（开启 0 / 关闭 0，达标）；
    - 首答可用性：开启 **18 / 20** vs 关闭 **16 / 20**，净增 **+2 组**（A07/A10/A16 三胜防幻觉保约束，A04 一负，未达 ≥ 3 组门槛）；
    - 转译等待成本：热启动中位数 **916 ms**（冷启动 **1104 ms**，均值 960 ms，范围 775–1409 ms，**0 超时**，达标）；
    - 日常可靠性：Linux + 真实 `codex-cli 0.177.4` 隔离环境 4/4 全过（Windows 实机待验）。
  - 严格按《开发计划》第 5 节标准正式定版：**Codex 保持按需预览 / 手动模式（`manual_preview_only`）**，暂不设为默认开启自动附加。
- **评测器统计与归因能力微调**（`checks/ab-eval.mjs`、`intent-bridge/scripts/core.mjs`）：
  - `ab-eval.mjs` 将主助手长回答生成超时放宽至 `60000 ms`（插件转译仍严格执行 `config.json` 的 `8000 ms`），修正 `agentMs` 统计落点为完整读完响应 JSON 后，并在 `sessions-private.json` 记录 `translatorReason` / `translatorCandidate`（盲评卷严格零泄露）以支持揭盲后逐题归因。
  - `core.mjs` 的 `interpret()` 新增可选参数 `includeDebug: true`（默认不传时返回结构与既有约定 100% 兼容）。

### 基于真实盲评首轮反馈的 3 类边角修复（`intent-bridge/scripts/core.mjs`）
- **A14 排除项否定介词防误杀**：在 `checkNegationAndScope` 与 `detectPolarity` 中允许否定词与排除项之间出现常见介词（如「不是从第 2 天开始」），同时保持肯定采用排除项（「从第 2 天开始」）仍被严格拦截。
- **A18 动补语“一次”防误杀**：在 `extractQuantities` 中仅对前方无频次/限额/赋值/序数词修饰的动补语「一次」（如「额外付费一次」「双击一次」）防误伤；「每天一次」「降到一次」「限制为一次」等仍按新增量化参数严格拦截。
- **A17 尾部多余花括号保守容错**：新增 `parseModelJsonObject()`，在标准 `JSON.parse` 失败且模型输出以 `{` 开头、`}}` 结尾时保守尝试去除 1 个多余尾部 `}`；真正截断或非法 JSON 仍返回 `invalid` 安全直通。
- 以上 3 类边角（含正反回归）与 `key` 防误粘贴保护均已固化至 `intent-bridge/bridge.test.mjs`（累计 **57 项**），且对 A14/A17/A18 完成真实 `deepseek-chat` 复测（全部返回 `ok`）。

### 版本测试对比
| 测试项 | v0.3.1 | v0.3.2 |
| --- | --- | --- |
| `cd intent-bridge && node --test` | 55 / 55 通过 | **57 / 57 通过**（新增 `key` 防误粘贴与 3 类真实模型边角回归） |
| `node checks/semantic-cases.mjs` | 8 / 8 通过（退出码 0） | **8 / 8 通过（退出码 0）** |
| `node checks/codex-e2e.mjs` | 6 / 6 真实 `codex-cli 0.177.4` 场景通过 | **6 / 6 真实 `codex-cli 0.177.4` 隔离场景通过（正常信任流程）** |
| `node checks/ab-eval.mjs --self-test` | 通过 | **通过** |
| `agy plugin validate intent-bridge` | 通过（Agent Plugins 1.1，`hooks 1`） | **通过（Agent Plugins 1.1，`hooks 1`）** |
| `node run.mjs demo` | 通过 | **通过** |
| DeepSeek 真实模型实测（`deepseek-chat`） | 待实跑 | **连通（1069 ms）、多行 `/paste`、4 控制用例、IB-08 2 组与 IB-09 20 组（40 会话）严格盲评全部完成** |

---

## [v0.3.1] - 2026-12-16

围绕**远程 OpenAI 兼容 HTTPS 接口零聊天暴露安全配置**与 **A01–A20（40 会话）真实模型盲评一键接入**完成小版本升级。依据当前阶段产品决策，本阶段采用远程 OpenAI 兼容 HTTPS 接口直接在本机实跑 20 组对照盲评，**暂缓扩展新宿主**，优先完成真实模型盲评并定版 Codex 试用与默认开关策略。

### 新增
- **统一本机 `0600` 密钥文件与环境变量优先级解析**（`intent-bridge/scripts/core.mjs`、`scripts/diagnostics.mjs`）：
  - 导出 `keyPath`（`join(dirname(configPath), 'api.key')`，随 `HOME`/`USERPROFILE` 自动隔离）、`resolveApiKey()`、`getApiKeySource()` 与 `isLocalEndpoint()`。
  - `resolveApiKey()` 严格遵循 `process.env.INTENT_BRIDGE_KEY` > `~/.intent-bridge/api.key`（去除首尾空白）的优先级，解决 Codex 钩子子进程与盲评脚本在非登录 Shell 下读取远程密钥的痛点，且绝不将密钥写入 `config.json`、日志或输出。
  - `core.mjs` 的 `interpret()`、`diagnostics.mjs` 的 `fetchAvailableModels()` 与 `diagnoseConnection()`、`run.mjs` 的 `setup` 模型列表探测统一采用 `await resolveApiKey()` 生成 `Authorization: Bearer <key>` 请求头。
- **远程 HTTPS 安全交互/命令行配置与独立密钥管理**（`intent-bridge/run.mjs`、`scripts/console.mjs`）：
  - **100% 保持本机配置交互流不变**：输入本机回环地址（`127.0.0.1`、`localhost`、`[::1]`）时，`allowRemote` 固定为 `false`，不追加任何额外提问，首次本机配置仍为两步问答零额外推理调用。
  - **远程 HTTPS 配置保护**：严格拒绝非本机 `http://` 明文地址及带凭据/查询参数地址；交互模式对远程 `https://` 地址明确提示数据外发风险并需显式确认 `y`/`yes` 开启 `allowRemote: true`，若未设置 `INTENT_BRIDGE_KEY` 可顺带输入可选密钥（TTY 下静默不回显，先在内存用于 `/v1/models` 探测与连接诊断，仅在连接测试通过并保存配置时以 `0600` 原子写入 `api.key`；任意步 `/cancel` 或连接测试失败均逐字节保留旧配置与旧密钥）；命令行非交互模式支持 `node run.mjs setup <model> <https-endpoint> --allow-remote`。
  - **独立密钥管理命令**：新增 `node run.mjs key [--clear|--status]` 与控制台 `/key`，支持在用户本机终端随时设置、更新、查询来源或删除 `~/.intent-bridge/api.key`（目录 `0700`、文件 `0600`），绝不回显密钥明文。
  - **增强 `node run.mjs check`**：输出配置文件路径、当前模型、完整请求去向、`allowRemote` 远程开关、开启状态以及密钥来源状态（`环境变量 INTENT_BRIDGE_KEY` / `本机 api.key` / `未配置`，绝不打印密钥值）。
- **盲评工具 `checks/ab-eval.mjs` 一键接入本机配置与中文建议报告**：
  - 未显式传 `--translator-url` / `--translator-model` 时，自动读取 `~/.intent-bridge/config.json`（经 `validate()` 校验）与 `resolveApiKey()`；未传 `--agent-url` / `--agent-model` 时默认复用同一接口、模型与密钥（支持 `--agent-model <主执行模型ID>` 与 `AB_EVAL_AGENT_KEY` 覆盖）。
  - 兼容主流远程 OpenAI 兼容接口：主执行请求默认使用 `role: 'developer'` 注入参考解读，若目标服务返回 HTTP 400/422 提示不支持 `developer` 角色，自动回退 `role: 'system'` 重试（亦支持 `--agent-note-role` 显式指定）。
  - 支持 `node checks/ab-eval.mjs --limit 2 --out eval-results/pilot`（IB-08 试跑）与 `node checks/ab-eval.mjs --out eval-results/round1`（IB-09 全量 20 组 40 会话），生成：
    1. `blind-sheet.md` / `blind-sheet.json`（左右随机打乱为「方案甲 / 方案乙」，完全隐藏开关状态与附加标记）；
    2. `sessions-private.json`（仅本地留存真实开关映射、每次转译耗时、候选解读原文与状态，严禁含密钥）；
    3. `metrics-preview.json`（客观调用与耗时统计：转译请求、附加、直通、语义拒绝、超时/异常、冷启动与热启动中位数）。
  - 支持 `node checks/ab-eval.mjs --score <输出目录>` 一键配对揭盲并按《开发计划》第 5 节四大指标生成完整中文报告 `verdict-report.md`（《20 组开关对照盲评与 Codex 默认模式建议报告》）。
  - `.gitignore` 新增 `eval-results/` 与 `api.key`，防止本地实跑对话或密钥文件被误提交。
- **v0.3.1 自动化测试与干净发布包**：
  - `intent-bridge/plugin.json` 更新至 `0.3.1`；在 `intent-bridge/bridge.test.mjs` 新增 3 组综合测试（累计 **55 项**），覆盖 `0600` `api.key` 读取与 `INTENT_BRIDGE_KEY` 优先级及零明文泄露断言、基于 `127.0.0.2` 真 TLS 服务的远程 HTTPS 交互/命令行配置及失败保底保留旧配置与旧密钥、以及 `ab-eval.mjs` 自动读取远程配置完成 `--limit 2` 试跑和 `--score <目录>` 揭盲报告闭环。
  - 构建干净发布包 `releases/intent-bridge-v0.3.1.zip` 并从全新临时目录解压完成全套 5 项复测。

### 版本测试对比
| 测试项 | v0.3.0 | v0.3.1 |
| --- | --- | --- |
| `cd intent-bridge && node --test` | 52 / 52 通过 | **55 / 55 通过**（新增密钥管理、真 TLS 远程配置与一键盲评闭环 3 组） |
| `node checks/semantic-cases.mjs` | 8 / 8 通过（退出码 0） | **8 / 8 通过（退出码 0）** |
| `node checks/codex-e2e.mjs` | 6 / 6 真实 `codex-cli 0.177.4` 场景通过 | **6 / 6 真实 `codex-cli 0.177.4` 隔离场景通过（正常信任流程）** |
| `node checks/ab-eval.mjs --self-test` | 通过 | **通过（含「方案甲/方案乙」盲评卷、`metrics-preview.json` 与 `verdict-report.md`）** |
| `agy plugin validate intent-bridge` | 通过（Agent Plugins 1.1，`hooks 1`） | **通过（Agent Plugins 1.1，`hooks 1`）** |
| `node run.mjs demo` | 通过 | **通过** |

---

## [v0.3.0] - 2026-12-16

围绕开发计划第三阶段 **IB-06、IB-07、IB-08、IB-09、IB-10** 及第 6 节多宿主离线加固，交付 Codex 项目级接入/停用/卸载向导、基于真实 `codex-cli 0.177.4` 正常信任流程的 6 场景端到端隔离验证、A01–A20 开关对照盲评工具链、核心语义校验精细化修正与多宿主边界全量回归。

### 新增
- **IB-06：Codex 项目级接入、停用与安全卸载向导**（`intent-bridge/scripts/codex.mjs`，集成至 `run.mjs` 与 `scripts/console.mjs`）：
  - 新增 `node run.mjs codex [status|install|disable|enable|uninstall] [--project <目录>] [--dry-run] [--yes]` 及控制台 `/codex` 交互命令。
  - 写入或卸载前先渲染 LCS 逐行差异预览（Diff）；支持 `--dry-run` 零写入演练，交互模式下需显式输入 `y`/`yes` 确认，回车/`n`/`/cancel` 取消且不改动任何文件。
  - 修改已有 `.codex/hooks.json` 前自动保留首次原始备份（`.codex/hooks.json.intent-bridge.bak`，后续绝不覆盖）并更新最近快照（`.intent-bridge.last.bak`）。
  - 幂等合并与去重：重复接入或移动插件目录后重接，始终原地更新并只保留 1 条本插件记录，原有其他事件与第三方钩子顺序、字段 100% 不变。
  - 不支持格式安全降级：遇损坏 JSON、顶层非对象、`hooks` 非对象、`UserPromptSubmit` 非数组或元素结构不兼容时，绝不改动用户 `.codex/hooks.json`，自动调用 `prepare()` 生成 `generated/codex.json` 片段并打印中文原因与手动参考路径安全退出。
  - 精确停用（`disable`）、重新启用（`enable`）与安全卸载（`uninstall`）：卸载仅删除本插件条目，并通过非插件配置规范化指纹检测后续人工修改，明确提示并 100% 保留原有及后续人工新增/修改的其他钩子。
- **IB-07：真实 Codex CLI 正常信任流程隔离会话验证脚本**（`checks/codex-e2e.mjs`）：
  - 在 `mktemp -d` 创建的隔离 `HOME`、`CODEX_HOME`、中文空格插件副本与中文空格测试项目内运行（严禁触碰宿主机真实配置；本机无 `codex` 时优雅跳过）。
  - 不依赖历史 `--dangerously-bypass-hook-trust` 逃生标志：通过隔离 `config.toml` 配置项目 `trust_level = "trusted"`，并走完 `codex-cli 0.177.4` 官方交互式 `"Hooks need review" -> "Review hooks" -> "t (trust all)"` 正常信任流程（由 Codex 自身将 `[hooks.state]` 哈希信任写入隔离 `config.toml`），实测通过全部 6 大真实会话场景（正常单次附加、R01 语义冲突零附加、`#raw` 零调用、503 断连零阻断、`codex disable` 停用零调用、叠加人工修改后 `codex uninstall` 卸载零调用且 100% 保留第三方钩子）。
- **IB-08～IB-10：A01–A20 标准对照集与 40 会话盲评评测器**（`checks/eval-cases.mjs`、`checks/ab-eval.mjs`）：
  - 固化《Intent-Bridge_开发计划.md》附录全部 20 组标准输入与判断要点（A01–A20）及 4 类控制用例（`/plan`、`#raw`、短回复 `好的`、故障/超时回退）。
  - 提供 `--self-test`（本机回环离线闭环自测：2 组试跑 → 20 组 40 会话轮换顺序 → 隐藏开关状态左右随机盲评表 `blind-sheet.json`/`.md` + 独立 `answer-key.json` → 按开发计划第 5 节四大试用标准自动决策）与真实接口评测/解盲汇总模式。
- **多宿主离线加固与版本更新**：
  - `intent-bridge/plugin.json` 更新至 `0.3.0`，通过 `agy plugin validate intent-bridge` 只读校验（Agent Plugins 1.1，`hooks 1`）。
  - 在 `intent-bridge/bridge.test.mjs` 新增 8 组综合测试（累计 **52 项**），覆盖 IB-06 全路径、A01–A20 全量正反例与 4 类控制用例、第 5 节盲评决策器、DeepSeek Harness 7 大完整边界（单条纯文本、多条用户消息、含图片、上游插件已改写、`AbortSignal` 取消、下游 `reject`、语义校验 `rejected`）以及 `plugin.json`/`hooks.json`/`prepare` 四宿主协议一致性。
- **文档与干净发布产物**：
  - 更新 `intent-bridge/README.md`（补充 Codex 项目级接入向导、一键回退与故障恢复指南、默认模式保守策略及 20 组盲评命令），同步更新 `PROGRESS.md` 与交接说明。
  - 构建干净发布包 `releases/intent-bridge-v0.3.0.zip`（含 `intent-bridge/`、`checks/*.mjs` 与 `CHANGELOG.md`，不含个人配置、密钥、`generated/`、`.bak` 或本机绝对路径），并从全新临时目录解压完成全量 5 项复测。

### 修复与改进
- **A01–A20 交叉检验精修 `scripts/core.mjs` 语义校验器**：
  - 修复否定动作分句误伤（A02/A06/A08）：在保护语素中补充 `不直接/不立即/不执行/不启动/不开发/不迁移/不实施/不落地` 等否定组合，并在分析包裹动词中允许前导连词 `并` 及更长修饰语的 `提供/给出...方向/方案/方法`（修复 A04/A08 正例误伤）。
  - 修复假设前提分句误伤（A12）：在咨询越权检查中识别 `假设/如果/若/在...前提下` 类纯假设前提分句（仍严格拦截尾部直接执行及后续越权分句）。
  - 补充日常非量化表达防误伤（A05/A16）：遮蔽固定词 `一次性` 及澄清问句中的 `哪两个/哪两项` 等指代疑问词（仍严格拦截擅自编造定量数字）。
  - 补齐范围保留与排查提问识别（A15/A17）：支持提取 `免费档和豪华档都留着` 类显式保留对象为防修改约束，并在咨询信号中补充 `先看(?!似|来|着)` 与 `怎么知道/如何确认/怎么排查/有没有跑起来`，精准拦截 A15/A17 的越权改写反例。

### 版本测试对比
| 测试项 | v0.2.0 | v0.3.0 |
| --- | --- | --- |
| `cd intent-bridge && node --test` | 44 / 44 通过 | **52 / 52 通过**（新增 IB-06、A01–A20、盲评决策与多宿主 8 组） |
| `node checks/semantic-cases.mjs` | 8 / 8 通过（退出码 0） | **8 / 8 通过（退出码 0）** |
| `node checks/codex-e2e.mjs` | 未实现 | **6 / 6 真实 `codex-cli 0.177.4` 隔离场景通过（正常信任流程）** |
| `node checks/ab-eval.mjs --self-test` | 未实现 | **20 组 40 会话 + 4 控制用例 + 盲评汇总闭环通过** |
| `agy plugin validate intent-bridge` | 未执行 | **通过（Agent Plugins 1.1，`hooks 1`）** |
| `node run.mjs demo` | 通过 | **通过** |

### 仍待真实环境验收项（严禁以离线模拟替代）
- 真实本机/远端大模型的 A01–A20（40 会话）真实盲评质量与冷/热启动耗时数据；
- Windows 实机双击 `start.cmd`、PowerShell/CMD 中文空格路径及 Windows 实机 Codex 会话验收；
- DeepSeek Harness、Claude Code、Gemini CLI、Antigravity App 的真实客户端端到端会话验证。

---

## [v0.2.0] - 2026-12-16

围绕开发计划第二阶段 **IB-03、IB-04、IB-05**，重点完善 Windows 双击启动检查与控制台模式/退出体验、增加独立连接诊断与可取消/失败保底重配置、支持显式多行粘贴整段提交与服务断连恢复。

### 新增
- **环境检查与连接诊断模块**（`intent-bridge/scripts/diagnostics.mjs`，并由 `scripts/core.mjs` 复导出）：
  - 导出 `checkNodeVersion(versionString)`，统一校验 Node.js 主版本 `>= 22`，低于要求时输出清晰中文升级指引。
  - 导出 `diagnoseConnection(cfg)`、`fetchAvailableModels`、`formatEndpointTarget`、`formatDiagnosisReport`，精确区分并诊断 5 类连接结果：`unavailable`（无服务/连接拒绝）、`model_not_found`（模型不存在，结合 `/v1/models` 列出可用模型）、`timeout`（超时，提示冷启动/预热/调高 `timeoutMs`）、`invalid`（HTTP 200 但非约定 JSON 结构）及 `ok`（连接正常，输出响应耗时、模型与完整请求去向）。
- **命令行诊断与安全重配命令**（`intent-bridge/run.mjs`）：
  - 启动时自动校验 Node.js 版本（低于 22 输出中文升级指引并以非 0 退出码退出）。
  - 新增 `node run.mjs test` / `node run.mjs diagnose` 连接诊断子命令；增强 `node run.mjs check` 展示配置文件路径、当前模型、完整请求去向（`<origin><pathname>`）、超时设置与开启状态。
  - 已有配置下执行交互式 `/setup`、`node run.mjs setup` 或 `node run.mjs setup --reconfigure` 进入可取消的重配流程：先展示当前模型与请求去向，任意步骤 `/cancel` 保留旧配置；覆盖写入前强制执行连接诊断，测试未通过则拒绝覆盖并完整保留旧配置，测试通过才原子替换保存并保留原有术语表。
- **控制台模式提示、多行整段提交与断连恢复**（`intent-bridge/scripts/console.mjs`）：
  - 启动与切换模式时明确展示当前模式（手动模式零调用 / AI 预览模式显示模型 ID 与完整请求去向，且明确不向主助手提交主任务）。
  - 新增 `/test`（同 `/check`）控制台内一键连接诊断。
  - 新增显式多行粘贴与整段提交：支持 `/paste`、`/multi`、`"""`、`<<<` 进入多行输入模式，单独一行输入 `/send`（或配对结束符 `"""` / `>>>`）将多行合并为单条完整原话提交（AI 预览模式仅发起 1 次请求，手动模式 0 次调用），输入 `/cancel` 放弃草稿。
  - 增强模型服务断连/5xx/超时恢复：控制台不崩溃退出，可继续输入、运行 `/test` 诊断或 `/manual` 立即切回手动模式；退出时明确输出边界提示（后续输入将交给系统终端而非本插件）。
- **Windows 启动脚本加固**（`intent-bridge/start.cmd`）：
  - 严格保持 UTF-8 无 BOM + CRLF（`\r\n`）换行，兼容含中文与空格的路径（`pushd "%~dp0"`），新增目录切换失败检查、缺 Node.js 检查、Node.js 主版本 `< 22` 检查与中文处理指引，所有失败与退出路径均保留窗口等待确认。
- **v0.2.0 离线自动化测试套件**（`intent-bridge/bridge.test.mjs`）：
  - 新增 7 组综合测试（累计 44 项），覆盖 `start.cmd` 字节级无 BOM/CRLF 与结构检查、`checkNodeVersion` 多版本边界、中文空格路径连续 3 条中文输入、五类连接诊断、取消或四类测试失败保底重配置、多行整段单次请求/手动零调用/草稿取消及真实端口关闭断连恢复。
- **发布产物**：构建干净可运行发布包 `releases/intent-bridge-v0.2.0.zip` 并在全新临时目录解压复测通过。

### 版本测试对比
| 测试项 | v0.1.2 | v0.2.0 |
| --- | --- | --- |
| `cd intent-bridge && node --test` | 37 / 37 通过 | **44 / 44 通过**（原 37 项 + v0.2.0 新增 7 项） |
| `node checks/semantic-cases.mjs` | 8 / 8 通过（退出码 0） | **8 / 8 通过（退出码 0）** |
| `node run.mjs demo` | 通过 | **通过** |

### 兼容性与待验说明
- 完整保留 `scripts/core.mjs` 既有导出接口、首次无配置 `/setup` 两步交互流（不额外消耗聊天推理调用）以及全部语义安全校验与跳过规则。
- 经只读复核本机 `11434`、`1234`、`8000`、`8080` 端口确认无运行中的真实 OpenAI 兼容模型服务；多行单次请求与断连恢复已通过本地回环模拟服务自动化验证，真实模型转译体感与 Windows 双击实机表现待对应环境验收。

---

## [v0.1.2] - 2026-12-16

围绕开发计划第一阶段 **IB-01** 与 **IB-02**，重点修复 v0.1.1 中四类高风险语义误判放行问题，同时保持原有对外接口与合法解读完全可用。

### 新增
- **IB-01 语义回归与泛化测试套件**（`intent-bridge/bridge.test.mjs`）：
  - 固化 `R01–R04` 四对基准正反例，覆盖修复前失败复现与修复后通过验证。
  - 新增泛化变体测试：多类否定词截断与禁止动作反转（R01 变体）、多种咨询/排查/评估句式越权升级（R02 变体）、多对象/多单位数值归属错位与调换语序合法正例（R03 变体）、中文成数/百分比/倍数/折数/分数/基数词新增拦截、同义数值规范化放行与日常非量化中文表达防误伤（R04 变体）。
  - 新增宿主侧（`hook.mjs` 四宿主与 `dsh.mjs`）语义拒绝零附加、正例恰好附加一次且保留原话测试，以及控制台 AI 预览遇到 `rejected` 时的中文提示与恢复测试。
- **独立语义校验与文本格式化解耦**（`intent-bridge/scripts/core.mjs`）：
  - 导出 `validateCandidate`、`formatNote`、`extractQuantities`，将四层语义校验与标准输出格式化彻底分离，并补充完整中文注释。
  - 新增独立状态码 `rejected`，用于区分「模型未提供有效增补的 `unchanged`」与「因语义风险被安全拦截的 `rejected`」。
- **文档与发布产物**：
  - 新增根目录 `CHANGELOG.md`、`PROGRESS.md`，更新 `Intent-Bridge_交接说明.md` 与 `intent-bridge/README.md`。
  - 构建干净可运行发布包 `releases/intent-bridge-v0.1.2.zip` 并完成临时目录解压复测。

### 修复与改进
- **R01 否定词与范围边界保护**：拦截截断紧邻前/后置否定词的 `constraints` 摘录（如「先别改表」→「改表」），拦截 `intent`/`question` 中对原文禁止或暂缓动作的肯定执行反转及对 `不是 X` 排除项的误用，任一违规均整段丢弃。
- **R02 咨询/分析越权升级拦截**：识别原文的疑问、风险评估、原因排查、方案探讨等只读模式，拦截候选 `intent` 中缺少分析咨询动词包裹的直接执行/修改命令，同时保留合法显式执行指令直通。
- **R03 对象-数量-单位归属校验**：除数值集合外，进一步核对每个数值与其单位（如「周」vs「天」、「天」vs「次」、「元」vs「个」）及就近绑定对象（如 `A 组`/`B 组`、`免费档`/`付费档`、`A 档`/`B 档`、三对象场景）的一致性，拒绝交叉对调并允许语序调换但归属一致的正例。
- **R04 中文数值规范化与防误伤**：解析并归一化阿拉伯数字、百分比与中文成数/折数/倍数/分数/基数词（如「三成」↔「30%」、「一半」↔「50%」），屏蔽「看一下」「一句话」「一起」「一定」「万一」「十分」「半天」「V 一 V」及不定冠词「一个」等日常非量化表达，避免误伤正例。
- **下游状态联动**：更新 `run.mjs` 与 `scripts/console.mjs`，在遇到 `rejected` 时输出清晰的中文说明（提示候选解读因语义校验未通过已丢弃、原话不受影响），且不误报服务故障；`hook.mjs` 与 `dsh.mjs` 在非 `ok` 状态下保持零附加直通。

### 修复前后离线测试对比
| 测试项 | v0.1.1 基线 | v0.1.2 修复后 |
| --- | --- | --- |
| `cd intent-bridge && node --test` | 18 / 18 通过（未含语义反例） | **37 / 37 通过**（含原 18 项 + 19 项新增语义/宿主/控制台测试） |
| `node checks/semantic-cases.mjs` | 4 / 8 通过，4 项反例失败（退出码 1） | **8 / 8 通过，0 项失败（退出码 0）** |
| `node run.mjs demo` | 通过 | 通过 |

### 兼容性说明
- 完全保留 `scripts/core.mjs` 既有导出接口：`configPath`、`marker`、`defaultURL`、`validate`、`skip`、`readConfig`、`interpret`。
- `interpret()` 在候选解读未通过语义校验时由旧版 `unchanged` 细分为 `rejected`（依然不返回 `note`）；`checks/semantic-cases.mjs`、`hook.mjs`、`dsh.mjs`、`console.mjs`、`run.mjs` 与 `bridge.test.mjs` 均已同步兼容。

---

## [v0.1.1] - 2026-12-15（接手基线）

- 来自交接包 `Intent-Bridge_AI交接包.zip` 内已核对的 11 个核心文件。
- 提供基础转译核心（`scripts/core.mjs`）、交互式控制台（`start.cmd`、`run.mjs`、`scripts/console.mjs`、`scripts/demo.mjs`）、四宿主钩子适配器（`scripts/hook.mjs`、`hooks.json`、`plugin.json`）及 DeepSeek Harness 监听器（`scripts/dsh.mjs`）。
- 存在已知局限：语义校验仅核对阿拉伯数字集合与简单子串包含，导致 R01–R04 四类错误解读被误放行。
