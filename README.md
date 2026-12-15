# Intent Bridge · 提示词意图转译插件

**当前版本：`v0.3.0`** · **运行环境：Node.js 22+（零外部依赖）**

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

## 版本演进与 v0.3.0 亮点

| 版本 | 对应任务 | 核心交付 |
| --- | --- | --- |
| **v0.1.2** | IB-01～IB-02 | 解耦四层独立语义安全校验（`validateCandidate` / `formatNote`），拦截否定截断（R01）、咨询越权升级（R02）、对象-数值/单位错位（R03）与中文数值编造（R04） |
| **v0.2.0** | IB-03～IB-05 | 加固 Windows `start.cmd`（UTF-8 无 BOM + CRLF + Node 22 检查）、5 类模型连接诊断（`test`/`diagnose`）、可取消且测试失败保底重配、`/paste` 多行整段单次提交与断连恢复 |
| **v0.3.0** | IB-06～IB-10 & 多宿主加固 | **Codex 项目级接入向导**（Diff 预览、原始备份保护、幂等去重、不支持格式降级、`disable`/`enable`/`uninstall` 保留人工修改）；**真实 `codex-cli 0.177.4` 正常信任流程 6 场景隔离端到端验证**；**A01–A20（40 会话）开关对照盲评工具链**与核心语义校验精修；**DeepSeek Harness 7 类完整边界回归**与 Agent Plugins 1.1 清单只读校验通过 |

---

## 仓库目录结构

```text
.
├── README.md                        # 仓库总览（本文件）
├── CHANGELOG.md                     # 版本变更记录（v0.1.1 → v0.3.0）
├── PROGRESS.md                      # 开发进度、多宿主状态与验证边界跟踪
├── .gitignore                       # 忽略本地配置、生成片段、日志与压缩包
├── intent-bridge/                   # 插件可运行主体（零 npm 依赖，Node.js 22+）
│   ├── README.md                    # 面向用户的中文使用、接入与一键回退指南
│   ├── plugin.json                  # Agent Plugins 1.1 清单（v0.3.0）
│   ├── hooks.json                   # Agent Plugins 1.1 UserPromptSubmit 声明
│   ├── run.mjs                      # CLI 主入口（chat/demo/setup/test/check/preview/prepare/codex）
│   ├── start.cmd                    # Windows 双击入口（UTF-8 无 BOM + CRLF + 环境检查）
│   ├── bridge.test.mjs              # 52 项离线自动化单测与多宿主回归测试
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
├── docs/                            # 项目规划与交接文档
│   ├── Intent-Bridge_开发计划.md     # 首轮 10 天开发计划、评估标准与 A01–A20 附录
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

# 3. 配置本机 OpenAI 兼容模型（如 Ollama），并执行连接与格式诊断
node run.mjs setup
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

## 自动化测试、真实 Codex 隔离验证与 A01–A20 盲评

```sh
# 1. 全量离线单测与多宿主回归测试（52 项）
cd intent-bridge && node --test

# 2. R01–R04 四对正反例独立语义检查（8 项）
node checks/semantic-cases.mjs

# 3. 真实 Codex CLI 正常信任流程 6 场景隔离端到端验证（本机无 codex 时自动优雅跳过）
node checks/codex-e2e.mjs

# 4. A01–A20（40 会话）开关对照盲评工具离线闭环自测
node checks/ab-eval.mjs --self-test

# 5. （可选）接入真实本机/远端模型执行 IB-08 2 组试跑与 IB-09 全量 20 组盲评
node checks/ab-eval.mjs \
  --translator-url http://127.0.0.1:11434/v1/chat/completions --translator-model <转译模型> \
  --agent-url http://127.0.0.1:11434/v1/chat/completions --agent-model <主助手模型> \
  --limit 2 --out ./eval-pilot
```

### 验证范围边界（实事求是声明）

| 验证维度 | 当前状态 | 说明 |
| --- | --- | --- |
| **离线/协议自动化（Linux，Node.js v24.22.3）** | **已全部通过** | `node --test` **52/52**、`semantic-cases.mjs` **8/8**、`ab-eval.mjs --self-test` 全链路、`agy plugin validate intent-bridge`（Agent Plugins 1.1，`hooks 1`）、`releases/intent-bridge-v0.3.0.zip` 干净目录解压 5 项全复测 |
| **Linux + 真实 `codex-cli 0.177.4` + 回环模拟接口** | **已通过（6/6 场景）** | `checks/codex-e2e.mjs` 在中文空格隔离路径中走完正常双层信任流程（零 `--dangerously-bypass-hook-trust`），验证原文完整、单次附加、语义拒绝零附加、`#raw` 跳过、503 断连零阻断、停用与卸载保留第三方钩子 |
| **真实大模型 A01–A20 盲评质量与延迟** | **待真实模型服务验收** | 本地未运行真实模型服务；在真实模型完成 40 会话盲评并满足第 5 节四大标准前，保持按需预览/显式项目接入的保守默认策略 |
| **Windows 实机与其余宿主实机端到端** | **待对应实机环境验收** | Windows 双击 `start.cmd` 与 Windows 实机 Codex、DeepSeek Harness / Claude Code / Gemini CLI / Antigravity App 实机安装会话均保持待实机验证标记 |

---

## 项目文档导航

- 使用说明、接入与一键回退指南：[`intent-bridge/README.md`](./intent-bridge/README.md)
- 版本变更记录：[`CHANGELOG.md`](./CHANGELOG.md)
- 开发进度与验证边界跟踪：[`PROGRESS.md`](./PROGRESS.md)
- 首轮开发计划与 A01–A20 样例附录：[`docs/Intent-Bridge_开发计划.md`](./docs/Intent-Bridge_开发计划.md)
- 版本交接说明与实机/盲评操作指南：[`docs/Intent-Bridge_交接说明.md`](./docs/Intent-Bridge_交接说明.md)
- 发布包构建与复测说明：[`releases/README.md`](./releases/README.md)
