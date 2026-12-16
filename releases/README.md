# 发布包说明（releases）

为保持公开 Git 仓库历史轻量整洁，`.gitignore` 默认忽略 `releases/*.zip` 二进制归档文件（本地已生成的 `intent-bridge-v0.1.2.zip`、`intent-bridge-v0.2.0.zip`、`intent-bridge-v0.3.0.zip`、`intent-bridge-v0.3.1.zip`、`intent-bridge-v0.3.2.zip` 仅保存在本地工作区，不提交到 Git 仓库）。

## 干净发布包包含清单（以 v0.3.2 为例）

- `CHANGELOG.md`
- `docs/Intent-Bridge_真实模型盲评报告.md`
- `intent-bridge/` 核心运行文件与自动化测试：`README.md`、`plugin.json`、`hooks.json`、`run.mjs`、`start.cmd`、`bridge.test.mjs`、`scripts/*.mjs`
- `checks/` 独立校验与评测脚本：`semantic-cases.mjs`、`eval-cases.mjs`、`ab-eval.mjs`、`codex-e2e.mjs`

打包时严格排除个人配置、密钥、`eval-results/`、`intent-bridge/generated/`、`.bak` 文件及任何本机绝对路径。

## 本地构建与全新目录复测

在仓库根目录运行以下命令即可重新生成干净发布包，并在全新临时目录解压完成全部 5 项复测：

```sh
# 1. 构建 v0.3.2 干净压缩包
python3 -c '
import zipfile
files = [
  "CHANGELOG.md",
  "docs/Intent-Bridge_真实模型盲评报告.md",
  "intent-bridge/README.md", "intent-bridge/bridge.test.mjs",
  "intent-bridge/hooks.json", "intent-bridge/plugin.json",
  "intent-bridge/run.mjs", "intent-bridge/start.cmd",
  "intent-bridge/scripts/codex.mjs", "intent-bridge/scripts/console.mjs",
  "intent-bridge/scripts/core.mjs", "intent-bridge/scripts/demo.mjs",
  "intent-bridge/scripts/diagnostics.mjs", "intent-bridge/scripts/dsh.mjs",
  "intent-bridge/scripts/hook.mjs",
  "checks/semantic-cases.mjs", "checks/eval-cases.mjs",
  "checks/ab-eval.mjs", "checks/codex-e2e.mjs",
]
with zipfile.ZipFile("releases/intent-bridge-v0.3.2.zip", "w", zipfile.ZIP_DEFLATED) as zf:
  for f in files:
    zf.write(f, arcname=f)
'

# 2. 解压至全新临时目录并复跑 6 项验证
CLEAN_DIR=$(mktemp -d)
python3 -m zipfile -e releases/intent-bridge-v0.3.2.zip "$CLEAN_DIR"
(cd "$CLEAN_DIR/intent-bridge" && node --test)
(cd "$CLEAN_DIR" && node checks/semantic-cases.mjs)
(cd "$CLEAN_DIR" && node checks/codex-e2e.mjs)
(cd "$CLEAN_DIR" && node checks/ab-eval.mjs --self-test)
(cd "$CLEAN_DIR/intent-bridge" && node run.mjs demo < /dev/null)
(cd "$CLEAN_DIR" && agy plugin validate intent-bridge)
rm -rf "$CLEAN_DIR"
```
