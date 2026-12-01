# Pi Skills & Extensions

存放 pi agent 的 skill 与扩展插件。

## 目录结构

```text
pi-skills-extensions/
├── skills/
│   ├── task-skill-advisor/
│   │   ├── SKILL.md
│   │   └── scripts/task_ledger.py
│   └── tech-doc-writer/
│       ├── SKILL.md
│       └── references/benchmark-report-example.md
├── extensions/
│   └── task-skill-advisor.ts
├── .gitignore
└── README.md
```

## 已包含

| 类型 | 名称 | 作用 |
|---|---|---|
| Skill | `task-skill-advisor` | 判断任务类型、维护台账、在重复任务达到阈值时建议固化为 skill |
| Skill | `tech-doc-writer` | 写简洁、证据优先的中文技术文档（部署/评测/替换/README） |
| Extension | `task-skill-advisor.ts` | 每次请求自动记录类型；支持每 7 天用模型复审记录并建议 workflow |

扩展与 task-skill-advisor skill 共用台账 `~/.pi/agent/skill-advisor/ledger.json`；扩展是自动执行入口，skill 提供规则与手动命令。

## 安装

```bash
git clone https://github.com/chenyuan1125/pi-skills-extensions.git
cd pi-skills-extensions

mkdir -p ~/.pi/agent/skills ~/.pi/agent/extensions
ln -sfn "$PWD/skills/task-skill-advisor" ~/.pi/agent/skills/task-skill-advisor
ln -sfn "$PWD/skills/tech-doc-writer" ~/.pi/agent/skills/tech-doc-writer
ln -sfn "$PWD/extensions/task-skill-advisor.ts" ~/.pi/agent/extensions/task-skill-advisor.ts
```

新开 pi 会话，或执行 `/reload`。

## tech-doc-writer

写作规范型 skill：按文档目的组织结构，不套固定模板；结论先行、数字带口径、命令可执行、限制与回滚写清。

```text
/skill:tech-doc-writer 写一份 <主题> 文档
```

## task-skill-advisor 配置

| 环境变量 | 默认 | 说明 |
|---|---|---|
| `SKILL_ADVISOR_LEDGER` | `~/.pi/agent/skill-advisor/ledger.json` | 台账路径 |
| `SKILL_ADVISOR_THRESHOLD` | `3` | 同类任务达到多少次才建议 |
| `SKILL_ADVISOR_MIN_SESSIONS` | `2` | 至少跨几个会话 |
| `SKILL_ADVISOR_COOLDOWN_DAYS` | `14` | 建议后的冷却天数 |
| `SKILL_ADVISOR_AUTO_REVIEW` | 未设置 | 设为 `1` 开启每 7 天模型复审 |
| `SKILL_ADVISOR_REVIEW_DAYS` | `7` | 复审间隔 |
| `SKILL_ADVISOR_REVIEW_MIN_NEW` | `5` | 至少新增多少条记录才复审 |
| `SKILL_ADVISOR_REVIEW_MODEL` | 当前会话模型 | 形如 `provider/model-id` |

扩展命令：

```text
/skill-advisor                  # 查看统计
/skill-advisor review           # 手动模型复审
/skill-advisor review force     # 忽略新增记录门槛
/skill-advisor decline <key>    # 30 天不再建议
/skill-advisor correct <id> <type> [workflow]
/skill-advisor reset [key]
```

## 添加新 skill

```text
skills/<name>/SKILL.md
```

`SKILL.md` 需要 frontmatter：

```yaml
---
name: <name>
description: <何时使用、能做什么>
---
```

## 添加新扩展

```text
extensions/<name>.ts
```

默认导出函数，参数为 pi 的 `ExtensionAPI`：

```ts
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function (pi: ExtensionAPI) {
  // pi.on(...)
  // pi.registerCommand(...)
}
```

扩展只依赖 Node 内置模块和 pi 提供的类型，不需要构建步骤。

## 注意

- 不提交台账、日志、密钥或包含个人路径的配置；
- `.gitignore` 已忽略 `ledger.json`、`*.log`、`__pycache__/`；
- 建议先在分支或私有仓库验证，再公开。
