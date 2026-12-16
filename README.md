# Intent Bridge · 提示词意图转译插件

**当前版本：`v0.3.2`** · **运行环境：Node.js 22+（零外部依赖）**

Intent Bridge 是一个面向 AI 编程与对话助手（Codex CLI、DeepSeek Harness、Claude Code、Gemini CLI、Antigravity App）的轻量级提示词意图转译插件。它在你按下发送后、主助手开始处理前，先用一个对话模型读一遍本轮口语化原话，补充一段**非约束性的意图解读、逐字摘录的限制条件与最多一个必要待核对问题**，帮助主助手减少误解与返工。

> **核心定位**：始终保留完整原话，附加内容仅作参考数据；不确定时宁可丢弃解读、原话直通；默认不自动改动宿主配置，所有接入均支持差异预览、自动备份、一键停用与安全卸载。

---

## 五大设计原则

1. **保留完整原话**：永不替换、篡改或截断用户输入；预览控制台绝不代替用户提交主任务。
2. **不确定时放弃解读**：独立四层语义校验覆盖否定词截断、咨询升级执行、中文/阿拉伯数值编造与对象-数量-单位错位；发现风险整段丢弃，原话无损送达。
3. **主动跳过与异常零阻断**：`#raw`、`/plan` 等斜杠命令、简短确认回复（如「好的」「继续」）、疑似凭据与超长输入自动直通；服务未启动、超时、5xx 或返回坏 JSON 时绝不阻断主助手。
4. **严格数据边界**：仅发送本轮原话与命中的术语词条，不读取聊天历史、项目文件、图片或宿主登录凭据；默认仅允许本机回环接口，远程接口须显式开启 `allowRemote: true` 并强制使用 HTTPS。
5. **配置完全可撤销**：项目级配置写入前先展示 Diff 差异预览并保留首次原始备份；不支持的格式零修改并安全降级生成手动片段；卸载仅移除本插件条目，100% 保留原有及后续人工修改的其他钩子。

---

## 版本演进与 v0.3.2 亮点

| 版本 | 对应任务 | 核心交付 |
| --- | --- | --- |
| **v0.1.2** | IB-01～IB-02 | 解耦四层独立语义安全校验（`validateCandidate` / `formatNote`），拦截否定截断（R01）、咨询越权升级（R02）、对象-数值/单位错位（R03）与中文数值编造（R04） |
| **v0.2.0** | IB-03～IB-05 | 加固 Windows `start.cmd`（UTF-8 无 BOM + CRLF + Node 22 检查）、5 类模型连接诊断（`test`/`diagnose`）、可取消且测试失败保底重配、`/paste` 多行整段单次提交与断连恢复 |
| **v0.3.0** | IB-06～IB-10 & 多宿主加固 | **Codex 项目级接入向导**（Diff 预览、原始备份保护、幂等去重、不支持格式降级、`disable`/`enable`/`uninstall` 保留人工修改）；**真实 `codex-cli 0.177.4` 正常信任流程 6 场景隔离端到端验证**；**A01–A20（40 会话）开关对照盲评工具链**与核心语义校验精修；**DeepSeek Harness 7 类完整边界回归**与 Agent Plugins 1.1 清单只读校验通过 |
| **v0.3.1** | 远程 HTTPS 安全配置 & 盲评一键接入 | **零聊天暴露的远程 HTTPS 配置与 `0600` 本机密钥文件**（`keyPath` + `resolveApiKey()`，`INTENT_BRIDGE_KEY` 优先于 `~/.intent-bridge/api.key`）；新增 `node run.mjs key [--clear]`、控制台 `/key`、交互/命令行远程 HTTPS 确认与失败保底保留旧配置及旧密钥、`check` 密钥来源状态（零明文）；升级 `checks/ab-eval.mjs` 自动读取本机配置与密钥一键实跑 IB-08/IB-09 并生成 `verdict-report.md` |
| **v0.3.2** | DeepSeek 真实盲评定版（IB-08～IB-10） & 实战加固 | **完成 DeepSeek 真实模型（`deepseek-chat`）连通诊断（1069 ms）、多行 `/paste` 试译、IB-08 2 组试跑与 IB-09 全量 20 组（40 会话）严格盲评**：严重错误 **0 例**、热启动中位数 **916 ms**（0 超时）、首答可用开启 **18/20** vs 关闭 **16/20**（净增 **+2 组**，< 3 组门槛），按第 5 节规则定版 **Codex 保持按需预览/手动模式（`manual_preview_only`）**；新增 `run.mjs key` 防多行命令误粘贴保护；基于首轮揭盲精修 `core.mjs` 3 类真实模型边角（否定介词、动补语“一次”、尾部多余 `}` 容错）并固化回归测试（**57 项全过**）；交付正式脱敏报告 [`docs/Intent-Bridge_真实模型盲评报告.md`](./docs/Intent-Bridge_真实模型盲评报告.md) |

---

## 仓库目录结构

```text
.
├── README.md                        # 仓库总览（本文件）
├── CHANGELOG.md                     # 版本变更记录（v0.1.1 → v0.3.2）
├── PROGRESS.md                      # 开发进度、阶段决策与验证边界跟踪
├── .gitignore                       # 忽略本地配置、密钥、生成片段、评测结果与压缩包
├── intent-bridge/                   # 插件可运行主体（零 npm 依赖，Node.js 22+）
│   ├── README.md                    # 面向用户的中文使用、远程安全配置、接入与一键回退指南
│   ├── plugin.json                  # Agent Plugins 1.1 清单（v0.3.2）
│   ├── hooks.json                   # Agent Plugins 1.1 UserPromptSubmit 声明
│   ├── run.mjs                      # CLI 主入口（chat/demo/setup/key/test/check/preview/prepare/codex）
│   ├── start.cmd                    # Windows 双击入口（UTF-8 无 BOM + CRLF + 环境检查）
│   ├── bridge.test.mjs              # 57 项离线自动化单测、真 TLS 远程配置与多宿主回归测试
│   └── scripts/
│       ├── core.mjs                 # 核心跳过、四层语义安全校验、格式化与转译调用
│       ├── diagnostics.mjs          # Node 22 检查与 5 类模型连接诊断模块
│       ├── console.mjs              # 连续中文预览控制台（含多行粘贴、/test、/codex）
│       ├── codex.mjs                # Codex 项目级接入、Diff 预览、备份合并、停用与卸载向导
│       ├── hook.mjs                 # Codex / Claude Code / Gemini CLI / Portable 进程钩子适配器
│       ├── dsh.mjs                  # DeepSeek Harness agent/pre-step 插件监听器
│       └── demo.mjs                 # 固定本地回环离线演示
├── checks/                          # 独立语义校验、真实 Codex 隔离验证与 20 组盲评工具
│   ├── semantic-cases.mjs           # R01–R04 四对正反例独立语义检查（8 项）
│   ├── eval-cases.mjs               # A01–A20 标准对照样例集与 4 类控制用例
│   ├── ab-eval.mjs                  # 20 组（40 会话）开关对照盲评运行器与决策汇总器
│   ├── codex-e2e.mjs                # 基于真实 Codex CLI 正常信任流程的 6 场景隔离 E2E 验证
│   └── host-test.py.txt             # 历史测试脚本归档（请勿作为常规安装步骤）
├── docs/                            # 项目规划、真实盲评报告与交接文档
│   ├── Intent-Bridge_开发计划.md     # 首轮 10 天开发计划、评估标准与 A01–A20 附录
│   ├── Intent-Bridge_真实模型盲评报告.md # DeepSeek 20 组（40 会话）脱敏盲评报告与默认模式定版结论
│   └── Intent-Bridge_交接说明.md     # 版本交接记录与实机/盲评操作指引
└── releases/
    └── README.md                    # 干净发布包构建与全新目录复测说明（*.zip 仅留本地）
```

---

## 快速开始

### 1. 环境要求
- **Node.js 22 或更高版本**（无需 `npm install`）。

### 2. 离线体验与本地试译
```sh
cd intent-bridge

# 1. 运行固定离线演示（无需模型或密钥）
node run.mjs demo

# 2. 进入连续中文预览控制台（支持手动零调用模式、多行粘贴 /paste ... /send）
#    Windows 用户可直接双击 intent-bridge/start.cmd
node run.mjs chat

# 3. 配置本机或远程 HTTPS OpenAI 兼容模型（远程密钥以 0600 单独保存在 ~/.intent-bridge/api.key）
node run.mjs setup
node run.mjs key --status
node run.mjs check
node run.mjs test
node run.mjs preview "这个通行证后面太肝了，帮我看看，免费档别动，先别改表。"
```

### 3. Codex CLI 项目级接入、停用与卸载向导
```sh
cd intent-bridge

# 查看目标项目接入状态
node run.mjs codex status --project /path/to/your-project

# 演练模式：仅预览 Diff 差异，不写入任何文件
node run.mjs codex install --project /path/to/your-project --dry-run

# 交互式接入（先展示 Diff，确认 y 后自动备份并幂等合并）
node run.mjs codex install --project /path/to/your-project

# 临时停用 / 重新启用 / 安全卸载（保留所有原有与后续人工修改的第三方钩子）
node run.mjs codex disable --project /path/to/your-project
node run.mjs codex enable --project /path/to/your-project
node run.mjs codex uninstall --project /path/to/your-project
```
> 接入后在 Codex CLI（`0.177.4+`）启动该项目时，请确认项目已被信任（`trust_level = "trusted"`），并在弹出的 **"Hooks need review"**（或 `/hooks`）界面审阅并信任本插件钩子。详细回退步骤见 [`intent-bridge/README.md`](./intent-bridge/README.md)。

---

## 自动化测试、真实 Codex 隔离验证与 A01–A20 一键盲评

```sh
# 1. 全量离线单测、真 TLS 远程安全配置与多宿主回归测试（57 项）
cd intent-bridge && node --test

# 2. R01–R04 四对正反例独立语义检查（8 项）
node checks/semantic-cases.mjs

# 3. 真实 Codex CLI 正常信任流程 6 场景隔离端到端验证（本机无 codex 时自动优雅跳过）
node checks/codex-e2e.mjs

# 4. A01–A20（40 会话）开关对照盲评工具离线闭环自测
node checks/ab-eval.mjs --self-test

# 5. 一键读取本机 ~/.intent-bridge/config.json 与 api.key / INTENT_BRIDGE_KEY 执行真实模型盲评
#    第一步（IB-08）：先试跑 2 组（4 会话）确认远程接口连通性与耗时
node checks/ab-eval.mjs --limit 2 --out eval-results/pilot

#    第二步（IB-09）：全量实跑 A01–A20 共 20 组（40 会话，可选 --agent-model 指定主执行模型）
node checks/ab-eval.mjs --out eval-results/round1

#    第三步：阅读 blind-sheet.md 并在 blind-sheet.json 完成盲评后，一键揭盲生成中文建议报告 verdict-report.md
node checks/ab-eval.mjs --score eval-results/round1
```

### 验证范围边界（实事求是声明）

| 验证维度 | 当前状态 | 说明 |
| --- | --- | --- |
| **离线/协议自动化（Linux，Node.js v24.22.3）** | **已全部通过** | `node --test` **57/57**（含 `key` 防多行误粘贴与 3 类真实模型边角回归、`0600` `api.key` 密钥优先级与零明文、真 TLS 远程 HTTPS 交互/命令行配置与保底、`ab-eval.mjs` 自动读取配置试跑与揭盲报告闭环）、`semantic-cases.mjs` **8/8**、`ab-eval.mjs --self-test` 全链路、`agy plugin validate intent-bridge`（Agent Plugins 1.1，`hooks 1`）、`releases/intent-bridge-v0.3.2.zip` 干净目录解压全复测 |
| **Linux + 真实 `codex-cli 0.177.4` + 回环模拟接口** | **已通过（6/6 场景）** | `checks/codex-e2e.mjs` 在中文空格隔离路径中走完正常双层信任流程（零 `--dangerously-bypass-hook-trust`），验证原文完整、单次附加、语义拒绝零附加、`#raw` 跳过、503 断连零阻断、停用与卸载保留第三方钩子 |
| **真实大模型连通、多行试译与 A01–A20 盲评（`deepseek-chat`）** | **已完成首轮 40 会话严格盲评** | 连通诊断 1069 ms、多行 `/paste` 单次请求与 4 控制用例全过；IB-09 盲评严重错误 **0 例**、热启动中位数 **916 ms**（0 超时）、首答可用 **18/20 vs 16/20（净增 +2 组）**；严格按第 5 节规则定版 **Codex 保持按需预览/手动模式（`manual_preview_only`）**，详见 [`docs/Intent-Bridge_真实模型盲评报告.md`](./docs/Intent-Bridge_真实模型盲评报告.md) |
| **Windows 实机与其余宿主实机端到端** | **待对应实机环境验收** | Windows 实机双击 `start.cmd`、Windows 实机 Codex 会话，以及 DeepSeek Harness / Claude Code / Gemini CLI / Antigravity App 实机端到端验证仍待对应环境补验 |

---

## 项目文档导航

- 使用说明、接入与一键回退指南：[`intent-bridge/README.md`](./intent-bridge/README.md)
- 版本变更记录：[`CHANGELOG.md`](./CHANGELOG.md)
- 开发进度与验证边界跟踪：[`PROGRESS.md`](./PROGRESS.md)
- 真实模型盲评与 Codex 默认模式决策报告：[`docs/Intent-Bridge_真实模型盲评报告.md`](./docs/Intent-Bridge_真实模型盲评报告.md)
- 首轮开发计划与 A01–A20 样例附录：[`docs/Intent-Bridge_开发计划.md`](./docs/Intent-Bridge_开发计划.md)
- 版本交接说明与实机/盲评操作指南：[`docs/Intent-Bridge_交接说明.md`](./docs/Intent-Bridge_交接说明.md)
- 发布包构建与复测说明：[`releases/README.md`](./releases/README.md)
