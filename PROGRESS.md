# Intent Bridge 开发进度跟踪（PROGRESS）

> 对照《[Intent-Bridge_开发计划.md](./docs/Intent-Bridge_开发计划.md)》维护。当前版本：**v0.3.1** · 更新日期：**2026-12-16**

## 阶段产品决策（2026-12-16）

1. **20 组真实模型开关盲评执行方式**：采用**远程 OpenAI 兼容 HTTPS 接口**直接在本机实跑 40 次独立对照会话并生成盲评卷（通过 v0.3.1 本机 `0600` 密钥文件与安全交互配置，全程无需在聊天窗口暴露 API Key）。
2. **下一阶段推进优先级**：**暂缓扩展新宿主**（DeepSeek Harness / Claude Code / Gemini CLI / Antigravity App 实机验证延后），优先完成真实模型 20 组盲评并定版 Codex 试用与默认开关策略。

## 一、本机开发环境探查记录（2026-12-16）

| 环境项 | 探查结果 | 说明 |
| --- | --- | --- |
| 操作系统 | Linux | 当前开发、离线测试与隔离 Codex CLI 实跑环境 |
| Node.js | `v24.22.3` | 满足 Node.js >= 22 要求 |
| Codex CLI | 已安装：`codex-cli 0.177.4` | 仅在 `mktemp -d` 隔离 `HOME`/`CODEX_HOME` 与临时项目中开展验证，未读写宿主机真实 `~/.codex` |
| Antigravity CLI（`agy`） | 已安装（支持 `agy plugin validate`） | 仅执行只读 `agy plugin validate intent-bridge` 校验通过（`hooks 1`），未执行 `install` |
| Claude Code CLI / Gemini CLI | 未安装 | 后续多宿主阶段需实机环境 |
| 本地模型服务端口复核（`11434` / `1234` / `8000` / `8080`） | 无运行中的 OpenAI 兼容模型服务 | `11434`、`1234`、`8080` 端口无服务；`8000` 端口非模型服务。本阶段均基于回环模拟服务完成链路与流程验证，真实模型转译质量与延迟保持待验 |

## 二、首轮 10 天核心任务清单（IB-01 至 IB-10）

| 阶段 / 版本 | 编号 | 开发任务 | 状态 | 实测数据与进展说明 |
| --- | --- | --- | --- | --- |
| v0.1.2（D1） | **IB-01** | 在 `bridge.test.mjs` 固化 R01–R04 及泛化变体与宿主零附加测试 | **已完成** | 修复前复现 4 反例失败；修复后全面固化回归测试 |
| v0.1.2（D2） | **IB-02** | 重构 `scripts/core.mjs` 独立语义校验与格式化解耦，联动状态提示 | **已完成** | `checks/semantic-cases.mjs` 8/8 通过；v0.3.0 经 A01–A20 交叉检验进一步精修否定分句、假设前提、保留对象与防误伤规则 |
| v0.2.0（D3） | **IB-03** | 完善 `start.cmd` 和 `scripts/console.mjs` 启动检查、模式提示及退出处理 | **已完成（离线自动化已验；Windows 实机待验）** | `start.cmd` 通过 UTF-8 无 BOM + CRLF 字节级校验、Node 22 检测与中文空格路径连续 3 条输入测试 |
| v0.2.0（D4） | **IB-04** | 在 `run.mjs` 增加连接测试、可取消重配置与当前模型/请求去向显示 | **已完成（离线回环已验；真实模型待验）** | 5 类连接诊断、`/cancel` 及测试失败保底保留旧配置全部通过 |
| v0.2.0（D5） | **IB-05** | 多行粘贴、明确整段提交与断连恢复 | **代码与回环闭环已完成（真实模型待验）** | `/paste`、`/multi`、`"""`、`<<<` + `/send` 单次提交、手动零调用与断连恢复全部通过 |
| v0.3.0（D6） | **IB-06** | Codex 项目级接入向导（差异预览、备份合并、去重、停用与卸载） | **已完成** | 新增 `scripts/codex.mjs` 并集成至 `run.mjs` 与 `console.mjs`；通过 `--dry-run`、交互取消、原始备份保护、旧路径去重、5 类不支持格式安全降级、`disable`/`enable` 与保留后续人工修改的安全卸载全量测试 |
| v0.3.0（D7） | **IB-07** | 真实 Codex CLI 正常信任流程隔离会话验证（原文、附加、跳过、断连、卸载） | **Linux + 真实 `codex-cli 0.177.4` + 回环接口已通过（Windows 实机与真实模型待验）** | 新增 `checks/codex-e2e.mjs`；实测确认 `codex-cli 0.177.4` 双层信任机制（项目 `trust_level = "trusted"` + 官方交互式 `Hooks need review` 写入 `[hooks.state]`），零逃生标志通过全部 6 大场景（含中文空格插件与项目路径） |
| v0.3.0（D8） | **IB-08** | 固化 A01–A20 20 组标准对照集与 4 类控制用例，支持先试跑 2 组 | **工具链与远程一键接入已完成（待本机配置远程密钥后实跑 2 组）** | 新增 `checks/eval-cases.mjs` 与 `checks/ab-eval.mjs`；A01–A20 全部 20 组正例 20/20 放行、反例 20/20 拦截、4 类控制用例全过；v0.3.1 支持自动读取 `~/.intent-bridge/config.json` 与 `api.key` 一键执行 `--limit 2 --out eval-results/pilot` |
| v0.3.0（D9） | **IB-09** | 40 会话盲评评测器、左右打乱盲评卷与第 5 节四大标准评分汇总 | **工具链与一键揭盲报告已完成（待本机配置远程密钥后实跑 40 会话）** | `checks/ab-eval.mjs` 生成「方案甲 / 方案乙」隐藏开关盲评卷、`sessions-private.json` 与 `metrics-preview.json`；`--score <输出目录>` 自动配对揭盲并按第 5 节四大标准生成中文《20 组开关对照盲评与 Codex 默认模式建议报告》（`verdict-report.md`） |
| v0.3.0（D10） | **IB-10** | 默认模式保守策略、文档/回退指南更新、干净打包与全新目录复测 | **v0.3.1 就绪（待真实模型盲评定夺 Codex 默认开启策略）** | `plugin.json` 更新至 `0.3.1`；新增零聊天暴露的远程 HTTPS 配置与 `0600` `api.key` 密钥管理；`node --test` **55/55**、`semantic-cases` **8/8**、`codex-e2e` **6/6**、`ab-eval --self-test` 与 `demo` 在全新目录解压 `releases/intent-bridge-v0.3.1.zip` 后全部复测通过 |

## 三、后续多宿主阶段跟踪（当前决策：暂缓实机扩展，先完成 Codex 真实盲评定版）

| 顺序 | 宿主 | 状态 | 验证重点与边界 |
| --- | --- | --- | --- |
| 1 | DeepSeek Harness | 离线 7 类边界已加固（待真实 `dsh` 客户端实机验证） | 已在 `bridge.test.mjs` 完整验证单条纯文本单次附加、多用户消息、含图片、上游插件已改写、`AbortSignal` 取消、下游 `reject` 与语义 `rejected` 零改写 |
| 2 | Claude Code | 离线协议与片段一致（待实机验证） | `UserPromptSubmit` 协议与 `generated/claude.json`（timeout 30）已核对；待真实客户端端到端验证 |
| 3 | Gemini CLI | 离线协议与片段一致（待实机验证） | `BeforeAgent` 协议与 `generated/gemini.json`（timeout 30000）已核对；待真实客户端端到端验证 |
| 4 | Antigravity App | 只读清单校验通过（待应用实机安装与会话验证） | `agy plugin validate intent-bridge` 已通过（Agent Plugins 1.1，`hooks 1`）；待真实应用 `install`/启用/附加/停用/卸载验证 |

## 四、当前明确标注的「已验证」与「未验证」边界

### 1. 已验证范围
- **离线/协议自动化已验证（Linux，Node.js v24.22.3）**：`node --test` **55/55**（含 `0600` `api.key` 密钥优先级与零明文、真 TLS 远程 HTTPS 交互/命令行配置及失败保底、`ab-eval.mjs` 自动读取远程配置试跑与揭盲报告闭环）、`checks/semantic-cases.mjs` **8/8**、`checks/ab-eval.mjs --self-test` 全链路、`agy plugin validate intent-bridge` 只读校验、`releases/intent-bridge-v0.3.1.zip` 全新临时目录解压复测。
- **Linux + 真实 `codex-cli 0.177.4` + 回环模拟接口端到端已验证**：`checks/codex-e2e.mjs` 在中文空格隔离路径下通过正常双层信任流程（零 `--dangerously-bypass-hook-trust`）完成全部 6 大场景验证。

### 2. 仍未验证范围（严禁以离线/回环模拟替代实机验收）
1. **真实大模型转译质量与 A01–A20 真实盲评（当前最高优先级）**：用户在本机终端完成远程 HTTPS 接口与密钥安全配置后，直接运行 `node checks/ab-eval.mjs --limit 2 --out eval-results/pilot` → `node checks/ab-eval.mjs --out eval-results/round1` → `node checks/ab-eval.mjs --score eval-results/round1`，根据实测报告定版 Codex 试用与默认开关策略。
2. **Windows 实机环境验收（次优）**：双击 `start.cmd`、PowerShell/CMD 中文空格路径及 Windows 实机下的 Codex CLI 会话与引号解析表现。
3. **其余宿主实机端到端验收（当前决策暂缓）**：DeepSeek Harness、Claude Code、Gemini CLI、Antigravity App 真实客户端安装与会话验证，待真实模型盲评与 Codex 策略定版后再推进。
