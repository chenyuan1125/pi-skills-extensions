---
name: task-skill-advisor
description: 判断用户请求的任务类型，维护本地计数台账；当同一类型反复出现且流程稳定时，建议把该流程固化为 skill。用于降低重复劳动，同时避免频繁打扰。任务开始/结束时使用，或用户主动要求分析重复任务时使用。
---

# 任务类型检测与 Skill 建议

目标：识别“反复做同一类事”，在合适的时候建议固化为 skill；不记录完整对话，不打断当前任务，不制造噪音。

## 一、何时运行

- 任务开始时：判断本次请求的**主类型**，必要时记下复杂度。
- 任务结束时：记录一次；若满足建议条件，在回答末尾加一行建议。
- 用户明确要求“看看我最近在重复做什么”时：直接查台账并汇总。

未加载本 skill 时不会自动运行。若要每次请求都自动判断，需在 `AGENTS.md` 或 pi 扩展里加一条固定指令；单靠 skill 只能按需加载。

## 二、任务类型判定

优先用稳定、可复用的类型名；不确定时用 `other`，不要硬凑。

| 类型 | 典型请求 |
|---|---|
| `code-change` | 改功能、重构、修 bug、加参数 |
| `debugging` | 排查报错、分析日志、复现问题 |
| `performance` | 优化耗时、显存、吞吐、批处理 |
| `docs` | 写文档、改 README、整理说明 |
| `data-analysis` | 评测、对比、统计、指标分析 |
| `deployment` | 容器、镜像、设备、环境、启动 |
| `packaging-release` | 打包、替换包、版本合并、交付 |
| `code-review` | 审代码、找风险、给修改建议 |
| `environment-setup` | 装依赖、配模型、配路径 |
| `research` | 查资料、选方案、调研 |
| `other` | 无法归入以上类型 |

判定规则：

1. 看**意图**（要达成什么），不看措辞。
2. 看**产物**（改代码/写文档/给数据/跑命令）。
3. 一次请求只记一个主类型；确有跨类时，记主类型，次类型只放在摘要里。
4. 寒暄、单次事实问答、一句话查询：不记录。

复杂度：

- `low`：一句话/单步能完成（查一个值、解释一个概念）。
- `medium`：2～4 步，或需要 1～2 次工具调用。
- `high`：多步骤、需要脚本/多文件修改/验证与回滚。

只有 `medium` / `high` 才值得建议 skill。

## 三、本地台账

脚本：`scripts/task_ledger.py`（标准库，无网络）。

```Bash
LEDGER=~/.pi/agent/skills/task-skill-advisor/scripts/task_ledger.py

# 任务结束时记录一次（summary ≤100 字，不写原始 prompt/文件内容）
python3 "$LEDGER" record \
  --type code-change \
  --summary "给检测器加批处理并验证结果" \
  --session "${PI_SESSION_ID:-unknown}" \
  --request-id "<本轮唯一标识>" \
  --complexity medium

# 检查是否该建议（--name 可指定更具体的 skill 名）
python3 "$LEDGER" check --type code-change --json --name batch-detector-tuning

# 建议过 / 用户拒绝
python3 "$LEDGER" mark-suggested --type code-change
python3 "$LEDGER" decline --type code-change

# 查看 / 清理
python3 "$LEDGER" list
python3 "$LEDGER" reset
```

台账默认在 `~/.pi/agent/skill-advisor/ledger.json`，仅保存类型、次数、会话数、时间、最多 5 条摘要；可用 `SKILL_ADVISOR_LEDGER` 改路径。写入是原子替换；同一 `--request-id` 会去重。`PI_SESSION_ID` 由 pi 提供，用于区分会话；取不到时用 `unknown`，此时“跨会话”条件不会满足。

## 四、建议条件

默认全部满足才建议：

1. 同类型出现 **≥3 次**；
2. 跨 **≥2 个会话**（避免一次长对话里重复计数）；
3. 复杂度为 `medium` / `high`；
4. 流程有可复用结构：≥2 个固定步骤，或 ≥2 次工具调用；
5. 没有已有 skill 覆盖同类流程；
6. 不在冷却期：上次建议在 14 天内，或用户拒绝后 30 天内。

阈值可用环境变量调整：`SKILL_ADVISOR_THRESHOLD`、`SKILL_ADVISOR_MIN_SESSIONS`、`SKILL_ADVISOR_COOLDOWN_DAYS`。

## 五、建议方式

只在当前回答**完成后**追加一行，不打断正文：

> 这类任务已出现 4 次（3 个会话）：加批处理 → 验证结果。是否固化为 skill `batch-detector-tuning`？我可以生成 SKILL.md、参数模板和验证清单。

规则：

- 给证据：次数、会话数、2 条摘要、拟用名称。
- 只问一次；用户同意后再创建 skill。
- 不要在同一条回答里既建议又长篇解释 skill 怎么写。
- 用户拒绝时调用 `decline`，30 天内不再提。
- 已建议过调用 `mark-suggested`，避免每次任务都提醒。
- 当前任务优先：建议不能替代或延迟原任务。

## 六、用户同意后

1. 在 `~/.pi/agent/skills/<name>/SKILL.md` 创建 skill，名称小写、连字符。
2. 内容只写**可复用流程**：触发条件、输入、步骤、命令、校验、失败处理、限制。
3. 把本次任务中的稳定部分提炼成步骤；一次性的路径/数据不要写死。
4. 可选：把重复脚本放进 `scripts/`，模板/示例放进 `references/`。
5. 创建后给出一行使用方式：`/skill:<name>`。

## 七、降噪与隐私

- 不记录：寒暄、单次事实查询、敏感内容、原始 prompt、文件内容、密钥。
- 摘要只写“做了什么”，不写“用户说了什么”。
- 同类建议最多每 14 天一次；用户拒绝后 30 天静默。
- 台账只在本机；用户可随时 `list` / `reset`。
- 不确定是否重复时，不记录、不建议。

## 八、输出约束

- 判断与记录是后台动作，不向用户展示分类过程。
- 建议最多一行，放在回答末尾；用户没问就不展开。
- 没有达到阈值时保持沉默，不要用“顺便建议”刷存在感。
