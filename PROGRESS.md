# Intent Bridge 开发进度跟踪（PROGRESS）

> 对照《[Intent-Bridge_开发计划.md](./docs/Intent-Bridge_开发计划.md)》维护。当前版本：**v0.3.2** · 更新日期：**2026-12-16**

## 阶段产品决策（2026-12-16）

1. **20 组真实模型开关盲评已基于 DeepSeek（`deepseek-chat`）完成**：通过本机 `0600` 密钥文件（零聊天暴露）完成 2 组试跑与 20 组（40 会话）先盲评后揭盲对照，完整报告见 [`docs/Intent-Bridge_真实模型盲评报告.md`](./docs/Intent-Bridge_真实模型盲评报告.md)。
2. **Codex 默认模式正式定版（`v0.3.2`）**：实测严重错误 **0 例**、热启动中位数 **916 ms**（0 超时）、首答可用开启 **18/20** vs 关闭 **16/20**（净增 **+2 组**，因基线已达 80% 略低于 ≥ 3 组门槛），按第 5 节规则正式保持**按需预览 / 手动模式（`manual_preview_only`）**，暂不默认开启自动附加。
3. **下一阶段推进优先级**：保持暂缓扩展新宿主，后续优先补测 Windows 实机双击/Windows Codex，并在更具区分度的真实长需求/术语表场景复测。

## 一、本机开发环境探查记录（2026-12-16）

| 环境项 | 探查结果 | 说明 |
| --- | --- | --- |
| 操作系统 | Linux | 当前开发、离线测试与隔离 Codex CLI 实跑环境 |
| Node.js | `v24.22.3` | 满足 Node.js >= 22 要求 |
| Codex CLI | 已安装：`codex-cli 0.177.4` | 仅在 `mktemp -d` 隔离 `HOME`/`CODEX_HOME` 与临时项目中开展验证，未读写宿主机真实 `~/.codex` |
| Antigravity CLI（`agy`） | 已安装（支持 `agy plugin validate`） | 仅执行只读 `agy plugin validate intent-bridge` 校验通过（`hooks 1`），未执行 `install` |
| Claude Code CLI / Gemini CLI | 未安装 | 后续多宿主阶段需实机环境 |
| 本地/远程模型服务探查 | 本地回环无模型；**已连通远程 DeepSeek（`deepseek-chat`）** | 本地 `11434`/`1234`/`8080` 无模型服务；已通过本机 `0600` `api.key` 实测远程 `https://api.deepseek.com/v1/chat/completions`（`deepseek-chat`）连通诊断 1069 ms 并完成 40 会话盲评 |

## 二、首轮 10 天核心任务清单（IB-01 至 IB-10）

| 阶段 / 版本 | 编号 | 开发任务 | 状态 | 实测数据与进展说明 |
| --- | --- | --- | --- | --- |
| v0.1.2（D1） | **IB-01** | 在 `bridge.test.mjs` 固化 R01–R04 及泛化变体与宿主零附加测试 | **已完成** | 修复前复现 4 反例失败；修复后全面固化回归测试 |
| v0.1.2（D2） | **IB-02** | 重构 `scripts/core.mjs` 独立语义校验与格式化解耦，联动状态提示 | **已完成** | `checks/semantic-cases.mjs` 8/8 通过；v0.3.0 经 A01–A20 交叉检验进一步精修否定分句、假设前提、保留对象与防误伤规则 |
| v0.2.0（D3） | **IB-03** | 完善 `start.cmd` 和 `scripts/console.mjs` 启动检查、模式提示及退出处理 | **已完成（离线自动化已验；Windows 实机待验）** | `start.cmd` 通过 UTF-8 无 BOM + CRLF 字节级校验、Node 22 检测与中文空格路径连续 3 条输入测试 |
| v0.2.0（D4） | **IB-04** | 在 `run.mjs` 增加连接测试、可取消重配置与当前模型/请求去向显示 | **已完成（真实 DeepSeek 已验）** | 5 类连接诊断、`/cancel` 及失败保底保留旧配置全部通过；v0.3.2 实测 `node run.mjs check` / `test` 连通 `deepseek-chat`（1069 ms）并加固 `key` 防多行误粘贴 |
| v0.2.0（D5） | **IB-05** | 多行粘贴、明确整段提交与断连恢复 | **已完成（真实 DeepSeek 已验）** | `/paste` 3 行中文 + `/send` 在真实 `deepseek-chat` 下仅触发 1 次解读且格式正常；4 控制用例（`/plan`、`#raw`、`好的`、超时/断连回退）真实配置全过 |
| v0.3.0（D6） | **IB-06** | Codex 项目级接入向导（差异预览、备份合并、去重、停用与卸载） | **已完成** | 新增 `scripts/codex.mjs` 并集成至 `run.mjs` 与 `console.mjs`；通过 `--dry-run`、交互取消、原始备份保护、旧路径去重、5 类不支持格式安全降级、`disable`/`enable` 与保留后续人工修改的安全卸载全量测试 |
| v0.3.0（D7） | **IB-07** | 真实 Codex CLI 正常信任流程隔离会话验证（原文、附加、跳过、断连、卸载） | **Linux + 真实 `codex-cli 0.177.4` + 回环接口已通过（Windows 实机待验）** | 新增 `checks/codex-e2e.mjs`；实测确认 `codex-cli 0.177.4` 双层信任机制（项目 `trust_level = "trusted"` + 官方交互式 `Hooks need review` 写入 `[hooks.state]`），零逃生标志通过全部 6 大场景（含中文空格插件与项目路径） |
| v0.3.2（D8） | **IB-08** | 固化 A01–A20 20 组标准对照集与 4 类控制用例，先试跑 2 组 | **已完成（真实 DeepSeek 2 组试跑已验）** | `eval-results/pilot-deepseek` 实跑 A01–A02 共 4 会话：2/2 `ok` 附加（冷启动 1309 ms、热启动 1164 ms、0 超时、0 严重错误），并修正 `ab-eval.mjs` 主助手端总耗时统计与 60s 长回答超时保护 |
| v0.3.2（D9） | **IB-09** | 40 会话严格盲评对照、揭盲归因与真实模型边角精修 | **已完成（真实 DeepSeek 40 会话盲评完成）** | `eval-results/deepseek-round1` 严格先盲评后揭盲（SHA-256 `62a0d151...00b72`）：严重错误 **0 例**、热启动中位数 **916 ms**（0 超时）、开启 18/20 vs 关闭 16/20（净增 **+2 组**）；揭盲精修 A14/A18/A17 三类真实模型边角并复测全过 |
| v0.3.2（D10） | **IB-10** | 默认模式定版、脱敏报告、文档更新、干净打包与全新目录复测 | **已完成（v0.3.2 定版交付；Windows 实机待验）** | 定版 Codex 保持按需预览/手动模式（`manual_preview_only`）；交付 `docs/Intent-Bridge_真实模型盲评报告.md`；`plugin.json` 更新至 `0.3.2`；`node --test` **57/57**、`semantic-cases` **8/8**、`codex-e2e` **6/6**、`ab-eval --self-test`、`demo` 与 `agy plugin validate` 在全新目录解压 `releases/intent-bridge-v0.3.2.zip` 后全部复测通过 |

## 三、后续多宿主阶段跟踪（当前决策：暂缓实机扩展，先完成 Codex 真实盲评定版）

| 顺序 | 宿主 | 状态 | 验证重点与边界 |
| --- | --- | --- | --- |
| 1 | DeepSeek Harness | 离线 7 类边界已加固（待真实 `dsh` 客户端实机验证） | 已在 `bridge.test.mjs` 完整验证单条纯文本单次附加、多用户消息、含图片、上游插件已改写、`AbortSignal` 取消、下游 `reject` 与语义 `rejected` 零改写 |
| 2 | Claude Code | 离线协议与片段一致（待实机验证） | `UserPromptSubmit` 协议与 `generated/claude.json`（timeout 30）已核对；待真实客户端端到端验证 |
| 3 | Gemini CLI | 离线协议与片段一致（待实机验证） | `BeforeAgent` 协议与 `generated/gemini.json`（timeout 30000）已核对；待真实客户端端到端验证 |
| 4 | Antigravity App | 只读清单校验通过（待应用实机安装与会话验证） | `agy plugin validate intent-bridge` 已通过（Agent Plugins 1.1，`hooks 1`）；待真实应用 `install`/启用/附加/停用/卸载验证 |

## 四、当前明确标注的「已验证」与「未验证」边界

### 1. 已验证范围
- **离线/协议自动化已验证（Linux，Node.js v24.22.3）**：`node --test` **57/57**（含 v0.3.2 `key` 防多行误粘贴与 3 类真实模型边角回归、`0600` `api.key` 密钥优先级与零明文、真 TLS 远程 HTTPS 交互/命令行配置及失败保底、`ab-eval.mjs` 自动读取远程配置试跑与揭盲报告闭环）、`checks/semantic-cases.mjs` **8/8**、`checks/ab-eval.mjs --self-test` 全链路、`agy plugin validate intent-bridge` 只读校验、`releases/intent-bridge-v0.3.2.zip` 全新临时目录解压复测。
- **真实模型验证已完成（DeepSeek `deepseek-chat` via HTTPS）**：IB-04 连通诊断（1069 ms）、首轮示例试译、IB-05 `/paste` 3 行单次提交、4 类控制用例、IB-08 2 组试跑、IB-09 全量 20 组（40 会话）严格盲评与 A14/A17/A18 精修复测全部完成。
- **Linux + 真实 `codex-cli 0.177.4` + 回环模拟接口端到端已验证**：`checks/codex-e2e.mjs` 在中文空格隔离路径下通过正常双层信任流程（零 `--dangerously-bypass-hook-trust`）完成全部 6 大场景验证。

### 2. 仍未验证范围（严禁以离线/回环模拟替代实机验收）
1. **Windows 实机环境验收**：双击 `start.cmd`、PowerShell/CMD 中文空格路径及 Windows 实机下的 Codex CLI 会话与引号解析表现。
2. **其余宿主实机端到端验收（当前决策暂缓）**：DeepSeek Harness、Claude Code、Gemini CLI、Antigravity App 真实客户端安装与会话验证。
3. **高区分度长需求/术语表场景复测（下一轮可选）**：本次标准 20 题中 `deepseek-chat` 基线已达 80%，后续可在真实复杂需求与配置 `terms` 词典的场景下复测以评估是否开启默认自动附加。
