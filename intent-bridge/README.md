# Intent Bridge · 提示词意图转译插件 0.3.2

在你按发送后、主助手开始处理前，先让另一个对话模型读一遍本轮原话。它可以补充一句意图解读、逐字摘录的限制，以及一个需要核对的问题。原话始终保留。主助手结合已有对话自行判断是否要追问。

> **默认模式策略（v0.3.2 正式定版）**：依据 DeepSeek 真实模型（`deepseek-chat`）A01–A20 共 20 组（40 会话）严格盲评结果（严重错误 **0 例**、热启动中位数 **916 ms**、首答可用开启 18/20 vs 关闭 16/20 净增 **+2 组**，因基线已达 80% 略低于 ≥ 3 组门槛），本插件当前保持**按需预览 / 手动模式（`manual_preview_only`）为默认策略**，绝不自动改动宿主配置；接入 Codex 测试项目需显式执行 `node run.mjs codex install`，且随时可一键 `codex disable` 或全局暂停回退。

## Windows 快速开始与启动排障

保留已安装的 **Node.js 22 或更高版本**。将整个文件夹解压到固定位置（支持含中文和空格的路径），双击 **start.cmd**。无需安装额外依赖。也可以在这个文件夹运行 `node run.mjs chat`。

看到 **请输入原话 >** 就可以直接输入中文，回车提交，可以连续使用。看到 **PS D:...>** 表示当前在 PowerShell 命令行，需先启动程序；退出预览时程序会明确提示后续输入将交给系统终端而非本插件。

- **启动自动检查**：`start.cmd` 采用 UTF-8 无 BOM 与 CRLF 换行，双击时会自动切换到插件目录、检查是否安装 `node.exe` 以及 Node.js 主版本号是否 `>= 22`。若缺少 Node.js 或版本过低，窗口会暂停保留并给出清晰中文升级指引；正常或异常退出时也会提示按任意键关闭。
- **手动模式**：显示「手动模式（不会调用任何 AI 模型）」时不会发起任何模型请求，每次提交生成一段可复制给常用 AI 的转译请求，不会向主助手提交主任务。
- **AI 预览模式**：显示「AI 预览模式」时会明确展示当前模型 ID 与完整请求去向（`模型 <model>，请求发往 <origin><pathname>`），每次提交仅向转译服务请求解读，不会向执行助手发起主任务。
- **多行粘贴与整段提交**：
  - 默认支持单行直接回车提交。
  - 若需一次粘贴多行中文并只发起一次转译请求，可先输入 `/paste`（或 `/multi`、`"""`、`<<<`）进入多行输入模式，连续粘贴多行内容（可含空行）后，单独一行输入 `/send`（`"""` / `<<<` 块亦支持对应结束符 `"""` / `>>>`）整段合并提交；输入 `/cancel` 可放弃草稿且不发起请求。
- **配置与连接诊断**：
  - 控制台内输入 `/setup` 可首次配置或**可取消地重新配置**本机模型或远程 HTTPS 接口（任意步骤输入 `/cancel` 取消并保留原配置）。配置远程 HTTPS 接口时会提示数据外发风险、要求显式确认 `allowRemote: true`，并可顺带以 `0600` 权限将可选密钥保存至 `~/.intent-bridge/api.key`（不写入 `config.json`）。已有配置重配或首次配置远程接口时，新配置必须通过连接诊断测试才会覆盖保存，测试失败自动完整保留旧配置与旧密钥。
  - 控制台内输入 `/key`（或 `/key --clear`、`/key status`）可随时安全设置、查看来源状态或清除本机 `0600` 密钥文件，全程绝不回显明文。
  - 控制台内输入 `/test`（或 `/check`）可一键诊断当前连接，精确区分「无服务」「模型不存在（附带可用模型列表）」「超时」「返回格式错误」「鉴权失败」与「连接正常」。
  - 模型服务中途断开或超时时，控制台不会崩溃或退出，可直接重试、输入 `/test` 排查，或输入 `/manual` 立即切回手动模式继续工作。
- **常用命令**：`/paste` 多行粘贴  `/send` 整段提交  `/setup` 配置或重配  `/key` 管理远程密钥  `/test` 诊断连接  `/codex` Codex 项目接入向导  `/manual` 切回手动  `/ai` 读取配置  `/help` 查看帮助  `/exit` 退出。
- 旧版个人配置会保留。如已接入宿主，在新目录运行 `node run.mjs codex install --project <项目目录>`（或 `node run.mjs prepare`）即可原地更新路径，不产生重复条目。单独预览无需接入宿主。

## 先看效果

用 **Node.js 22 或更高版本**。把整个文件夹解压到固定位置，在该目录打开终端。无需 npm install。

```sh
node run.mjs demo
```

在交互式终端中，演示完成后会进入手动输入模式。离线演示使用本机回环上的固定模拟回答，无需模型、账号或密钥，也不会安装插件。演示里的“通行证后面太肝了”可能指每天任务太久，也可能指赛季满级困难。这两种情况需要不同的分析，插件只标出疑点。

## 换成你的话

1. 准备一个可调用的对话模型。若已运行 Ollama，先用 `ollama list` 查看本机已有的对话模型。没有模型时可以从 [Ollama 模型库](https://ollama.com/library) 选择适合自己机器的模型。这个程序不下载模型、也不读取主助手的登录信息。
2. 运行下面三行。首次配置回车可使用本机 Ollama 的地址，然后选模型或填入模型 ID。也可填其他本机 OpenAI 兼容服务的 **完整 Chat Completions 地址**。选择能按要求返回 JSON 文本的对话模型。

```sh
node run.mjs setup
node run.mjs test
node run.mjs preview "这个通行证后面太肝了，帮我看看，免费档别动，先别改表。"
```

命令行亦支持以下排查、密钥与重配命令：

- `node run.mjs check`：查看配置文件路径、当前模型、完整请求去向、超时设置、`allowRemote` 远程状态、开启状态以及密钥来源状态（`环境变量 INTENT_BRIDGE_KEY` / `本机 api.key` / `未配置`，绝不打印密钥明文）。
- `node run.mjs test`（同 `node run.mjs diagnose`）：测试当前模型连接与 JSON 返回格式，输出耗时与故障修复建议。
- `node run.mjs key [--clear|--status]`：在自己本机终端随时设置、更新、查询来源或清除 `~/.intent-bridge/api.key`（目录 `0700`、文件 `0600`，TTY 下隐藏输入回显且绝不写入 `config.json`）。v0.3.2 内置防多行命令误粘贴保护：若输入包含空格、制表符、换行、`&&`/`;` 或 `node`/`npm`/`cd` 等常见命令前缀，将拒绝写入并保留已有密钥。
- `node run.mjs setup`（交互终端）、`node run.mjs setup --reconfigure` 或 `node run.mjs setup <模型> <https完整地址> --allow-remote`：首次配置或重新配置本机/远程 HTTPS 模型；严禁非本机 `http://` 明文地址；任意步骤输入 `/cancel` 或连接诊断未通过时，均自动完整保留旧配置与旧密钥。

预览只请求转译模型。遇到已明确的指令可能直接放行。若超时，可先预热模型，再调整个人配置里的 `timeoutMs`。终端命令可能留在 shell 历史中，预览请用模拟数据。

## 接入你正在用的助手

`setup` 创建个人配置和 `generated` 目录里的本机接入片段，不改任何宿主设置。移动文件夹或更换 Node.js 路径后，运行 `node run.mjs prepare` 重新生成片段，或对 Codex 项目直接再次运行 `node run.mjs codex install --project <项目目录>` 原地更新路径。路径以**运行助手的机器**为准。

### Codex CLI（推荐：内置项目级接入向导）

v0.3.0 提供安全的项目级接入、差异预览、自动备份、停用与卸载向导（仅操作 `<目标项目>/.codex/hooks.json`，绝不修改全局 `~/.codex`）：

```sh
# 1. 查看项目接入状态
node run.mjs codex status --project /path/to/your-project

# 2. 仅预览变更差异，不写入任何文件（演练模式）
node run.mjs codex install --project /path/to/your-project --dry-run

# 3. 交互式接入（先展示 Diff 差异，确认输入 y 后自动备份并合并）
node run.mjs codex install --project /path/to/your-project

# 4. 临时停用该项目自动附加（保留其他钩子，仍可用 start.cmd / chat 按需预览）
node run.mjs codex disable --project /path/to/your-project

# 5. 重新启用该项目自动附加
node run.mjs codex enable --project /path/to/your-project

# 6. 安全卸载（仅移除本插件条目；若检测到后续人工修改其他钩子，完整保留修改）
node run.mjs codex uninstall --project /path/to/your-project
```

也可在预览控制台内直接输入 `/codex` 启动交互向导。自动化脚本可追加 `--yes` 跳过交互确认。

**安全机制与 Codex CLI 信任要求**：
- **自动备份**：修改已存在的 `.codex/hooks.json` 前自动保存首次原始备份 `.codex/hooks.json.intent-bridge.bak`（后续操作绝不覆盖最初备份）与最近备份 `.intent-bridge.last.bak`。
- **幂等去重**：重复接入或移动插件目录后重接，始终原地更新并只保留 1 条本插件记录，原有其他事件与第三方钩子顺序、字段 100% 不变。
- **格式不兼容安全降级**：若目标 `.codex/hooks.json` 为损坏 JSON 或结构不兼容，绝不改动原文件，而是自动生成 `generated/codex.json` 片段并打印中文原因与手动参考路径后安全退出。
- **Codex CLI 0.177.4+ 双层信任激活**：
  1. 项目本身需被 Codex 信任（如首次进入项目确认信任，或 `config.toml` 中该项目的 `trust_level = "trusted"`）；
  2. 新增或修改 `.codex/hooks.json` 后，启动 Codex 会弹出 **"Hooks need review"** 审阅提示（也可在会话内输入 `/hooks`），审阅并确认信任后（按 `t` 或选择信任）Codex 会将钩子内容哈希持久化至用户 `config.toml` 的 `[hooks.state]`，之后正常会话即可自动触发，无需也不建议使用任何跳过信任的逃生标志。
  3. 本机绝对路径不宜提交到团队仓库，建议将项目内个人 `.codex/hooks.json` 调整按团队规范管理。

### 一键回退与故障恢复指南

遇到误导解读、服务异常或想临时关闭自动附加时，可按需选择以下任一回退方式（全部立即可逆、绝不阻断原助手）：

1. **单条跳过**：在提问最前面加上 `#raw `（例如 `#raw 原样发送这句话`），本轮 0 次调用转译模型，原话直接交给主助手。
2. **项目级停用（推荐）**：运行 `node run.mjs codex disable --project <目标项目>`，立即停止该项目自动触发，保留所有第三方钩子；随时可用 `start.cmd` 或 `node run.mjs chat` 手动按需预览，待确认后运行 `codex enable` 恢复。
3. **全局暂停（覆盖全部宿主）**：编辑 `~/.intent-bridge/config.json`，将 `"enabled": true` 改为 `"enabled": false`（每次请求动态读取，无需重启宿主即可立即生效，所有适配器均 0 次调用）。
4. **项目级安全卸载**：运行 `node run.mjs codex uninstall --project <目标项目>`，预览差异后仅剔除 Intent Bridge 自身条目，原有钩子及接入后人工新增/修改的其他钩子 100% 完整保留；如需极端回滚至最初文件，可直接参考同目录下的 `.codex/hooks.json.intent-bridge.bak`。
5. **服务断连容错**：转译模型未启动、返回 5xx、超时或格式异常时，钩子自动返回 `{}` 并让主助手照常处理完整原话，不会阻断主任务。

### DeepSeek Harness

在本目录启动一次。以下命令只给这次启动加载插件。可将 web 换成 tui。

```sh
dsh web --patch ./generated/dsh.yml
```

插件在 `agent/pre-step` 等其他处理程序返回后，只给来源为 `user` 的单条纯文本追加说明。多条用户消息批次、含图片消息、其他插件已改写的文本、取消信号（`AbortSignal`）、下游 `reject` 及语义校验拒绝的结果均保持原行为不改写。下次启动去掉 `--patch` 即可停用。

### Claude Code、Gemini CLI

只选你需要的那一行。目标文件不存在时可创建对应目录并复制片段为目标文件。已有文件请先备份，再合并 `hooks` 内对应事件的数组条目，保留原有设置。不要重复注册。建议先在测试项目试用。

| 助手 | 本机生成的片段 | 项目内目标文件 | 触发点 |
| --- | --- | --- | --- |
| Codex CLI | `generated/codex.json`（推荐直接用 `node run.mjs codex install`） | `.codex/hooks.json` | `UserPromptSubmit` |
| Claude Code | `generated/claude.json` | `.claude/settings.json` | `UserPromptSubmit` |
| Gemini CLI | `generated/gemini.json` | `.gemini/settings.json` | `BeforeAgent` |

Windows 宿主的 shell 引号规则可能不同，若路径带空格的命令启动失败，可先用短路径验证。

### Antigravity App

包根目录提供 Agent Plugins 1.1 的 `plugin.json` 与 `hooks.json`。适用于支持该规范 `UserPromptSubmit` 的 Antigravity App 2.39.0 起的版本。安装工具也需支持 1.1。在包根目录可先用 `agy plugin validate .` 验证，验证通过后用 `agy plugin install .` 安装，并在应用的插件管理中检查及启用。运行环境 PATH 内需有 `node`。停用时在插件管理中关闭。本包没有为早期 CLI 的 `PreInvocation` 事件注册处理器。

## 个人配置和隐私

运行 `node run.mjs check` 查看实际配置路径、当前模型与完整请求去向，运行 `node run.mjs test` 诊断连接。默认是用户主目录下的 `.intent-bridge/config.json`，由以上适配器共用。每次解析都会重新读取。在非交互终端无参数再次运行 `setup` 会保留原文件；在交互终端或控制台中重新配置时，取消或连接测试失败同样会完整保留原文件。示例中的 `model` 请换成真实模型 ID。

```json
{
  "enabled": true,
  "endpoint": "http://127.0.0.1:11434/v1/chat/completions",
  "model": "your-local-model",
  "allowRemote": false,
  "timeoutMs": 8000,
  "terms": {
    "免费档": "完成通行证任务后无需购买即可领取的奖励轨道",
    "追赶": "让晚加入或缺勤玩家补回进度的机制"
  }
}
```

- 将 `enabled` 设为 `false` 可全局暂停。用 `#raw ` 开头跳过单条解读，前缀也会保留给主助手。“继续”“好的”、斜杠命令、超长消息和部分疑似凭据自动跳过。
- 每条符合条件的请求最多额外调用一次转译模型（每个钩子实例）。如果出现超时、模型异常、无法解析的格式，或候选解读未通过独立语义安全校验，插件不追加任何内容（状态返回 `rejected`），宿主照常处理原话。
- **四层独立语义安全保护**：在附加解读前，程序会对候选结果中的 `intent`、`constraints` 和 `question` 进行四层独立校验：
  1. **否定与范围保护**：拦截截断原文否定词的约束摘录（如「先别改表」被截成「改表」），以及反转原文禁止/保留对象（如「免费档和豪华档都留着」）的指令。
  2. **咨询与执行区分**：当原话处于提问、风险询问、原因排查或只读方案探讨模式时，拦截擅自升级为「立即修改/删除/合并/开发」等直接执行口吻的解读，同时允许合法的否定约束分句（如「不直接替换」「不执行迁移」）与假设前提分句（如「假设将每日次数降低到 3 次，分析其影响」）。
  3. **中文与阿拉伯数值校验**：同时识别阿拉伯数字、百分比与中文成数/折数/倍数/分数/基数词，拦截擅自新增的量化参数，并对「看一下」「一句话」「一次性」「一起」「一定」「万一」「十分」「半天」等日常非量化表达做防误伤处理。
  4. **对象-数量-单位归属校验**：检查多对象数值与时间/金额/频次单位的绑定关系，拦截对象与数量交叉对调或单位串换，同时允许语序调整但归属一致的合法表达。
  规则校验旨在拦截高风险误导，无法覆盖所有自然语言边界；不确定时优先丢弃整段解读、确保原话无损送达。
- 转译模型只能看到插件内置的编辑说明、本轮文字和原话命中的词条。插件不主动读取对话记录、项目文件或图片。默认只允许本机转译服务；若明确要把文本交给远程服务，可通过交互式 `node run.mjs setup`（确认后写入 `allowRemote: true`）或 `node run.mjs setup <模型> <https完整地址> --allow-remote` 填写受信任的 HTTPS 完整接口地址。需要认证时优先读取环境变量 `INTENT_BRIDGE_KEY`，未设置环境变量时自动回退读取本机 `0600` 权限文件 `~/.intent-bridge/api.key`（由 `node run.mjs key` 或交互式远程 `setup` 安全写入，绝不写入 `config.json`、日志或盲评报告）。
- 转译是推测，不能代替权限审批。Codex 会把附加内容作为开发者上下文。对不可信输入或涉及删改、发布、付款等敏感操作，建议停用自动附加、单独预览。

## 怎么判断是否值得长期用（20 组对照盲评工具）

仓库 `checks/ab-eval.mjs` 已内置标准 20 组（A01–A20，共 40 次独立会话）与 4 类控制用例的开关对照盲评工具，**默认自动读取 `~/.intent-bridge/config.json` 与本机密钥（`INTENT_BRIDGE_KEY` 或 `~/.intent-bridge/api.key`）**，无需在命令行明文粘贴密钥：

```sh
# 1. 离线回环闭环自测（无需外部模型或密钥，验证评测与盲评汇总流程）
node ../checks/ab-eval.mjs --self-test

# 2. 完成本机或远程 HTTPS 配置后：按 IB-08 先试跑 2 组（4 次独立会话）验证连通性与耗时
node ../checks/ab-eval.mjs --limit 2 --out ../eval-results/pilot

# 3. 确认无误后按 IB-09 跑全量 20 组（40 次独立会话，自动轮换先后顺序，可选 --agent-model 指定更强主执行模型）
node ../checks/ab-eval.mjs --out ../eval-results/round1
# 如需用不同密钥调用主执行模型，可通过环境变量 AB_EVAL_AGENT_KEY 覆盖

# 4. 人工阅读 blind-sheet.md（已打乱为「方案甲 / 方案乙」并隐藏开关状态），在 blind-sheet.json 填好盲评后一键揭盲生成中文建议报告 verdict-report.md
node ../checks/ab-eval.mjs --score ../eval-results/round1
```

产物说明（`eval-results/` 已加入 `.gitignore`，严禁入库）：
- `blind-sheet.md` / `blind-sheet.json`：左右随机打乱为「方案甲 / 方案乙」、完全隐藏开关状态与附加标记的盲评卷；
- `sessions-private.json`：仅本地留存真实开关映射、每次转译耗时、候选解读原文及是否直通/拒绝/超时（评分前请勿打开，且严禁包含任何密钥）；
- `metrics-preview.json`：客观调用与耗时统计（总请求、附加数、语义拒绝数、超时/异常数、冷启动耗时、热启动中位数耗时）；
- `verdict-report.md`：运行 `--score <目录>` 后生成的完整中文《20 组开关对照盲评与 Codex 默认模式建议报告》。

判定标准：严重错误 = 0、20 组首答可用数净增 ≥ 3 组、实际转译热启动耗时中位数 ≤ 2000 ms（且存在有效调用）、日常可靠性（单次注册/重复注册/断连/卸载）4 项全过。未全部达标前，建议保持按需预览模式，不默认开启自动附加。

## 验证范围

- **离线/回环自动化已验证（Linux，Node.js 22+）**：
  - `node --test`：**57 / 57 全部通过**（含 v0.3.2 新增的 `run.mjs key` 防多行命令误粘贴保护、DeepSeek 真实盲评首轮发现的 3 类边角回归，以及全量基础回归、R01–R04 与变体、IB-03～IB-06、A01–A20 正反例与 4 控制用例、盲评决策器、DSH 7 类边界、真 TLS 远程配置与一键盲评闭环）。
  - `node ../checks/semantic-cases.mjs`：**8 / 8 全部通过**。
  - `node ../checks/ab-eval.mjs --self-test`：**20 组 40 会话 + 4 类控制用例 + 盲评汇总与 `verdict-report.md` 全链路自测通过**。
  - `agy plugin validate .`（只读校验）：**通过（Agent Plugins 1.1，`hooks 1`）**。
- **真实模型（DeepSeek `deepseek-chat`）连通、多行试译与 20 组严格盲评已完成**：
  - 真实接口诊断通过（1069 ms）、首轮示例试译通过、`/paste` 3 行多行单次提交与 4 类控制用例全过；
  - IB-08 2 组试跑与 IB-09 全量 20 组（40 会话）盲评完成：严重错误 **0 例**、热启动中位数 **916 ms**（0 超时）、首答可用开启 **18/20** vs 关闭 **16/20**（净增 **+2 组**），按第 5 节标准正式定版为**保留按需预览 / 手动模式**；首轮暴露的 3 类真实模型边角（A14 否定介词、A18 动补语“一次”、A17 尾部多余 `}`）已在 v0.3.2 精修并复测通过。完整报告见仓库 `docs/Intent-Bridge_真实模型盲评报告.md`。
- **真实 Codex CLI 0.177.4 + 回环模拟接口端到端已验证（Linux 隔离临时目录，含中文与空格路径）**：
  - `node ../checks/codex-e2e.mjs`：**6 大场景全部通过**（走正常项目信任 + 官方交互式 `Hooks need review` 信任流程，零逃生标志：正常口语请求单次附加、语义冲突拦截零附加、`#raw` 跳过零调用、503 断连零阻断、项目级 `codex disable` 停用零调用、叠加人工修改后 `codex uninstall` 卸载零调用且 100% 保留第三方钩子）。
- **尚未验证（需对应实机环境补验，严禁以离线模拟替代）**：
  1. Windows 实机双击 `start.cmd`、PowerShell/CMD 中文空格路径及 Windows 实机 Codex 会话表现；
  2. DeepSeek Harness、Claude Code、Gemini CLI、Antigravity App 的真实客户端端到端安装与会话验证。

## 接口参考

- [DeepSeek Harness 的 pre-step 决策](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/agent/src/runtime-types.ts) · [本地插件](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/index.md)
- [Codex Hooks](https://developers.openai.com/codex/hooks/) · [Claude Code Hooks](https://code.claude.com/docs/en/hooks) · [Gemini CLI Hooks](https://geminicli.com/docs/hooks/reference/)
- [Antigravity 插件规范](https://antigravity.google/docs/build-plugins/) · [Ollama 兼容接口](https://docs.ollama.com/api/openai-compatibility)
