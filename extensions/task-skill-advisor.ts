import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

type Complexity = "low" | "medium" | "high";

interface RecordEntry {
  id: string;
  session: string;
  ts: string;
  summary: string;
  heuristic_type: string;
  model_type?: string | null;
  effective_type: string;
  workflow?: string | null;
  complexity: Complexity;
  reviewed_at?: string | null;
}

interface Entry {
  count: number;
  sessions: string[];
  examples: string[];
  first_seen: string | null;
  last_seen: string | null;
  complexity: Complexity;
  last_suggested: string | null;
  declined_until: string | null;
}

interface LegacyType {
  count: number;
  sessions: string[];
  examples: string[];
  complexity: Complexity;
}

interface WorkflowEntry {
  type: string;
  record_ids: string[];
  sessions: string[];
  examples: string[];
  complexity: Complexity;
  last_suggested: string | null;
  declined_until: string | null;
}

interface Ledger {
  version: 2;
  records: RecordEntry[];
  types: Record<string, Entry>;
  workflows: Record<string, WorkflowEntry>;
  legacy_types: Record<string, LegacyType>;
  last_review: string | null;
  last_review_model: string | null;
}

interface Suggestion {
  suggest: boolean;
  key: string;
  kind: "workflow" | "type" | "none";
  count: number;
  sessions: number;
  complexity: Complexity;
  examples: string[];
  proposed_name: string;
  reason: string;
}

const TYPE_LABELS: Record<string, string> = {
  "code-change": "改代码/加功能",
  debugging: "排查报错",
  performance: "性能优化",
  docs: "写文档",
  "data-analysis": "评测/数据分析",
  deployment: "部署/环境",
  "packaging-release": "打包/发布",
  "code-review": "代码审查",
  "environment-setup": "环境/依赖配置",
  research: "调研/选型",
  other: "其他",
};

const SKILL_NAMES: Record<string, string> = {
  "code-change": "code-change-workflow",
  debugging: "debug-playbook",
  performance: "perf-tuning",
  docs: "doc-writer",
  "data-analysis": "eval-report",
  deployment: "deploy-runbook",
  "packaging-release": "release-packaging",
  "code-review": "code-review",
  "environment-setup": "env-setup",
  research: "tech-research",
  other: "task-workflow",
};

const TYPE_RULES: Array<[string, RegExp]> = [
  ["docs", /((写|整理|生成|改|补)[^，。；\n]{0,8}(文档|readme|说明|报告|注释)|文档|readme|markdown)/i],
  ["debugging", /(报错|错误|异常|失败|排查|定位|debug|traceback|stack|crash|不生效|没反应|卡住|hang)/i],
  ["performance", /(性能|优化|耗时|变慢|加速|吞吐|batch|显存|内存|延迟|并发|p99|太慢)/i],
  ["deployment", /(部署|容器|镜像|docker|npu|ascend|驱动|cann|环境变量|启动服务|端口|挂载)/i],
  ["packaging-release", /(打包|替换包|升级包|交付|发布|合并到|合入|patch|tar\.gz|install\.sh)/i],
  ["data-analysis", /(评测|测试|对比|指标|准确率|召回|混淆矩阵|benchmark|数据集|统计|实验)/i],
  ["code-review", /(审查|review|代码质量|风险|漏洞|安全)/i],
  ["environment-setup", /(安装|依赖|配置|环境|pip|conda|模型路径|python.?版本)/i],
  ["research", /(调研|选型|比较|哪个好|资料|搜索|查一下|了解)/i],
  ["code-change", /(修改|实现|重构|新增|删除|加个|改成|修复|写.*代码|函数|接口|模块|扩展|插件|skill|bug)/i],
];

const ACK_RE = /^(继续|好的|好|可以|行|嗯|谢谢|ok|yes|no|继续吧|不用了|算了)[。.!！]?$/i;
const ORDER: Record<Complexity, number> = { low: 0, medium: 1, high: 2 };

function ledgerPath(): string {
  return process.env.SKILL_ADVISOR_LEDGER || join(homedir(), ".pi/agent/skill-advisor/ledger.json");
}

function nowIso(): string {
  return new Date().toISOString();
}

function parseDate(value: string | null): number | null {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : null;
}

function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "other";
}

function emptyEntry(): Entry {
  return {
    count: 0,
    sessions: [],
    examples: [],
    first_seen: null,
    last_seen: null,
    complexity: "low",
    last_suggested: null,
    declined_until: null,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function readComplexity(value: unknown): Complexity {
  return value === "medium" || value === "high" ? value : "low";
}

function readEntry(value: unknown): Entry {
  const raw = isRecord(value) ? value : {};
  return {
    count: typeof raw.count === "number" ? raw.count : 0,
    sessions: readStringArray(raw.sessions),
    examples: readStringArray(raw.examples),
    first_seen: typeof raw.first_seen === "string" ? raw.first_seen : null,
    last_seen: typeof raw.last_seen === "string" ? raw.last_seen : null,
    complexity: readComplexity(raw.complexity),
    last_suggested: typeof raw.last_suggested === "string" ? raw.last_suggested : null,
    declined_until: typeof raw.declined_until === "string" ? raw.declined_until : null,
  };
}

function readLegacy(value: unknown): LegacyType {
  const raw = isRecord(value) ? value : {};
  return {
    count: typeof raw.count === "number" ? raw.count : 0,
    sessions: readStringArray(raw.sessions),
    examples: readStringArray(raw.examples),
    complexity: readComplexity(raw.complexity),
  };
}

function readWorkflow(value: unknown): WorkflowEntry {
  const raw = isRecord(value) ? value : {};
  return {
    type: typeof raw.type === "string" ? slug(raw.type) : "other",
    record_ids: readStringArray(raw.record_ids),
    sessions: readStringArray(raw.sessions),
    examples: readStringArray(raw.examples),
    complexity: readComplexity(raw.complexity),
    last_suggested: typeof raw.last_suggested === "string" ? raw.last_suggested : null,
    declined_until: typeof raw.declined_until === "string" ? raw.declined_until : null,
  };
}

function readRecord(value: unknown): RecordEntry | null {
  const raw = isRecord(value) ? value : null;
  if (!raw || typeof raw.id !== "string" || typeof raw.ts !== "string") return null;
  const heuristic = typeof raw.heuristic_type === "string" ? slug(raw.heuristic_type) : "other";
  const effective = typeof raw.effective_type === "string" ? slug(raw.effective_type) : heuristic;
  return {
    id: raw.id,
    session: typeof raw.session === "string" ? raw.session : "unknown",
    ts: raw.ts,
    summary: typeof raw.summary === "string" ? raw.summary : "",
    heuristic_type: heuristic,
    model_type: typeof raw.model_type === "string" ? slug(raw.model_type) : null,
    effective_type: effective,
    workflow: typeof raw.workflow === "string" && raw.workflow ? slug(raw.workflow) : null,
    complexity: readComplexity(raw.complexity),
    reviewed_at: typeof raw.reviewed_at === "string" ? raw.reviewed_at : null,
  };
}

function readMap<T>(value: unknown, reader: (v: unknown) => T): Record<string, T> {
  const out: Record<string, T> = {};
  if (!isRecord(value)) return out;
  for (const [key, item] of Object.entries(value)) out[key] = reader(item);
  return out;
}

function loadLedger(): Ledger {
  const path = ledgerPath();
  if (!existsSync(path)) {
    return {
      version: 2,
      records: [],
      types: {},
      workflows: {},
      legacy_types: {},
      last_review: null,
      last_review_model: null,
    };
  }

  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!isRecord(raw)) throw new Error("bad ledger");

    if (raw.version === 2 && Array.isArray(raw.records)) {
      return {
        version: 2,
        records: raw.records
          .map(readRecord)
          .filter((r): r is RecordEntry => r !== null),
        types: readMap(raw.types, readEntry),
        workflows: readMap(raw.workflows, readWorkflow),
        legacy_types: readMap(raw.legacy_types, readLegacy),
        last_review: typeof raw.last_review === "string" ? raw.last_review : null,
        last_review_model: typeof raw.last_review_model === "string" ? raw.last_review_model : null,
      };
    }

    // v1 -> v2：旧 aggregates 转成 legacy，避免复审重算时丢历史计数
    const types = readMap(raw.types, readEntry);
    const legacy: Record<string, LegacyType> = {};
    for (const [type, entry] of Object.entries(types)) {
      legacy[type] = {
        count: entry.count,
        sessions: entry.sessions,
        examples: entry.examples,
        complexity: entry.complexity,
      };
    }
    return {
      version: 2,
      records: [],
      types,
      workflows: {},
      legacy_types: legacy,
      last_review: null,
      last_review_model: null,
    };
  } catch {
    return {
      version: 2,
      records: [],
      types: {},
      workflows: {},
      legacy_types: {},
      last_review: null,
      last_review_model: null,
    };
  }
}

function saveLedger(data: Ledger): void {
  const path = ledgerPath();
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
  renameSync(tmp, path);
}

function addToAggregate(
  map: Record<string, Entry>,
  type: string,
  session: string,
  summary: string,
  complexity: Complexity,
  ts: string,
): void {
  const entry = map[type] || (map[type] = emptyEntry());
  entry.count += 1;
  entry.last_seen = ts;
  if (!entry.first_seen || ts < entry.first_seen) entry.first_seen = ts;
  if (session && !entry.sessions.includes(session)) entry.sessions.push(session);
  entry.sessions = entry.sessions.slice(-50);
  if (summary && !entry.examples.includes(summary)) entry.examples.push(summary);
  entry.examples = entry.examples.slice(-5);
  if (ORDER[complexity] > ORDER[entry.complexity]) entry.complexity = complexity;
}

function rebuild(data: Ledger): void {
  const oldTypes = data.types || {};
  const oldWorkflows = data.workflows || {};
  const types: Record<string, Entry> = {};

  for (const [type, legacy] of Object.entries(data.legacy_types || {})) {
    const entry = types[type] || (types[type] = emptyEntry());
    entry.count += legacy.count || 0;
    for (const s of legacy.sessions || []) if (!entry.sessions.includes(s)) entry.sessions.push(s);
    entry.examples = (legacy.examples || []).slice(-5);
    if (ORDER[legacy.complexity] > ORDER[entry.complexity]) entry.complexity = legacy.complexity;
  }

  for (const rec of data.records) {
    addToAggregate(types, rec.effective_type, rec.session, rec.summary, rec.complexity, rec.ts);
  }

  for (const [type, entry] of Object.entries(types)) {
    const old = oldTypes[type];
    if (old) {
      entry.last_suggested = old.last_suggested || null;
      entry.declined_until = old.declined_until || null;
    }
  }

  const workflows: Record<string, WorkflowEntry> = {};
  for (const rec of data.records) {
    if (!rec.workflow) continue;
    const wf = workflows[rec.workflow] || (workflows[rec.workflow] = {
      type: rec.effective_type,
      record_ids: [],
      sessions: [],
      examples: [],
      complexity: "low",
      last_suggested: null,
      declined_until: null,
    });
    wf.type = rec.effective_type;
    wf.record_ids.push(rec.id);
    if (rec.session && !wf.sessions.includes(rec.session)) wf.sessions.push(rec.session);
    if (rec.summary && !wf.examples.includes(rec.summary)) wf.examples.push(rec.summary);
    wf.examples = wf.examples.slice(-5);
    if (ORDER[rec.complexity] > ORDER[wf.complexity]) wf.complexity = rec.complexity;
  }

  for (const [key, wf] of Object.entries(workflows)) {
    const old = oldWorkflows[key];
    if (old) {
      wf.last_suggested = old.last_suggested || null;
      wf.declined_until = old.declined_until || null;
    }
  }

  data.types = types;
  data.workflows = workflows;
}

export function classifyPrompt(prompt: string) {
  const raw = (prompt || "").trim();
  const compact = raw.replace(/\s+/g, " ");

  if (!raw || raw.startsWith("/") || ACK_RE.test(raw) || compact.length < 4) {
    return { skip: true, type: "other", complexity: "low" as Complexity, summary: "" };
  }

  let type = "other";
  for (const [name, re] of TYPE_RULES) {
    if (re.test(raw)) {
      type = name;
      break;
    }
  }

  let complexity: Complexity = "low";
  if (
    /(全流程|多文件|重构|排查|部署|迁移|批量|端到端|设计|架构|训练|压测|评测|替换包)/.test(raw) ||
    raw.length > 200
  ) {
    complexity = "high";
  } else if (
    raw.length > 30 ||
    /(然后|并且|以及|验证|测试|脚本|命令|对比)/.test(raw) ||
    ["performance", "deployment", "packaging-release", "data-analysis", "debugging", "code-review", "code-change", "docs"].includes(type)
  ) {
    complexity = "medium";
  }

  return { skip: false, type: slug(type), complexity, summary: compact.slice(0, 120) };
}

export function recordPrompt(prompt: string, session = "unknown") {
  const c = classifyPrompt(prompt);
  if (c.skip) return null;

  const data = loadLedger();
  const ts = nowIso();
  data.records.push({
    id: `${ts}-${randomUUID().slice(0, 8)}`,
    session,
    ts,
    summary: c.summary,
    heuristic_type: c.type,
    model_type: null,
    effective_type: c.type,
    workflow: null,
    complexity: c.complexity,
    reviewed_at: null,
  });
  data.records = data.records.slice(-2000);

  rebuild(data);
  saveLedger(data);
  return { ...c, count: data.types[c.type]?.count || 0 };
}

export function checkSuggestion(key: string, proposedName = ""): Suggestion {
  const k = slug(key);
  const data = loadLedger();
  const threshold = Number(process.env.SKILL_ADVISOR_THRESHOLD || 3);
  const minSessions = Number(process.env.SKILL_ADVISOR_MIN_SESSIONS || 2);
  const cooldownDays = Number(process.env.SKILL_ADVISOR_COOLDOWN_DAYS || 14);

  const wf = data.workflows[k];
  const entry = data.types[k];
  const kind: "workflow" | "type" | "none" = wf ? "workflow" : entry ? "type" : "none";

  const count = wf ? wf.record_ids.length : entry ? entry.count : 0;
  const sessions = wf ? wf.sessions.length : entry ? entry.sessions.length : 0;
  const complexity: Complexity = wf ? wf.complexity : entry ? entry.complexity : "low";
  const examples = (wf ? wf.examples : entry ? entry.examples : []).slice(-2);
  const lastSuggested = parseDate(wf ? wf.last_suggested : entry ? entry.last_suggested : null);
  const declinedUntil = parseDate(wf ? wf.declined_until : entry ? entry.declined_until : null);

  const reasons: string[] = [];
  if (!wf && !entry) reasons.push("no records");
  if (count < threshold) reasons.push(`count ${count} < ${threshold}`);
  if (sessions < minSessions) reasons.push(`sessions ${sessions} < ${minSessions}`);
  if (complexity === "low") reasons.push("complexity low");
  if (lastSuggested && Date.now() - lastSuggested < cooldownDays * 86400000) reasons.push("cooldown");
  if (declinedUntil && declinedUntil > Date.now()) reasons.push("declined");

  return {
    suggest: reasons.length === 0,
    key: k,
    kind,
    count,
    sessions,
    complexity,
    examples,
    proposed_name: proposedName || (wf ? k : SKILL_NAMES[k] || `${k}-workflow`),
    reason: reasons.length === 0 ? "ok" : reasons.join("; "),
  };
}

export function markSuggested(key: string): void {
  const data = loadLedger();
  const k = slug(key);
  if (data.workflows[k]) data.workflows[k].last_suggested = nowIso();
  else if (data.types[k]) data.types[k].last_suggested = nowIso();
  else return;
  saveLedger(data);
}

export function declineType(key: string): void {
  const data = loadLedger();
  const k = slug(key);
  if (data.workflows[k]) data.workflows[k].declined_until = new Date(Date.now() + 30 * 86400000).toISOString();
  else if (data.types[k]) data.types[k].declined_until = new Date(Date.now() + 30 * 86400000).toISOString();
  else return;
  saveLedger(data);
}

export function resetLedger(type = ""): void {
  const data = loadLedger();
  const k = slug(type);
  if (type) {
    data.records = data.records.filter((r) => r.effective_type !== k && r.workflow !== k);
    delete data.legacy_types[k];
    delete data.types[k];
    delete data.workflows[k];
    rebuild(data);
  } else {
    data.records = [];
    data.types = {};
    data.workflows = {};
    data.legacy_types = {};
    data.last_review = null;
    data.last_review_model = null;
  }
  saveLedger(data);
}

function formatSuggestion(s: Suggestion): string {
  const label = TYPE_LABELS[s.key] || TYPE_LABELS[s.kind === "workflow" ? "" : s.key] || s.key;
  const examples = s.examples.length ? `示例：${s.examples.join("；")}。` : "";
  return `这类任务已出现 ${s.count} 次（${s.sessions} 个会话）：${label}。${examples}是否固化为 skill \`${s.proposed_name}\`？`;
}

function buildReviewPrompt(records: RecordEntry[]): string {
  const rows = records.map((r) =>
    [r.id, r.session, r.ts, r.summary, r.heuristic_type, r.complexity]
      .map((v) => String(v).replace(/[\t\r\n]+/g, " "))
      .join("\t"),
  ).join("\n");

  return [
    "你是任务分类器。根据下面的用户任务记录，为每条记录选择最合适的类型和可复用流程名。",
    `允许的 type: ${Object.keys(TYPE_LABELS).join(", ")}`,
    "workflow: 小写字母/数字/连字符，表示稳定工作流，例如 detector-batch-optimization；没有明显流程时给空字符串。",
    "只输出 JSON，不要解释，不要 Markdown 代码块。",
    '格式: {"records":[{"id":"...","type":"...","workflow":"..."}]}',
    "",
    "id\tsession\tts\tsummary\theuristic_type\tcomplexity",
    rows,
  ].join("\n");
}

function parseJsonObject(text: string): unknown | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as unknown;
  } catch {
    return null;
  }
}

function pickReviewModel(ctx: ExtensionContext) {
  const spec = process.env.SKILL_ADVISOR_REVIEW_MODEL || "";
  if (spec.includes("/")) {
    const [provider, ...rest] = spec.split("/");
    const model = ctx.modelRegistry?.find?.(provider, rest.join("/"));
    if (model) return model;
  }
  return ctx.model || null;
}

export async function reviewRecords(ctx: ExtensionContext, force = false) {
  const data = loadLedger();
  const since = parseDate(data.last_review);
  const minNew = Number(process.env.SKILL_ADVISOR_REVIEW_MIN_NEW || 5);
  const candidates = data.records.filter((r) => {
    if (!r.reviewed_at) return true;
    return since !== null && Date.parse(r.ts) > since;
  });

  if (!candidates.length) return { ok: false, reason: "no new records" };
  if (!force && candidates.length < minNew) {
    return { ok: false, reason: `new records ${candidates.length} < ${minNew}` };
  }

  const model = pickReviewModel(ctx);
  if (!model) return { ok: false, reason: "no model" };
  if (ctx.modelRegistry?.hasConfiguredAuth && !ctx.modelRegistry.hasConfiguredAuth(model)) {
    return { ok: false, reason: "model auth not configured" };
  }

  const batch = candidates.slice(-200);
  const prompt = buildReviewPrompt(batch);
  let response;
  try {
    response = await ctx.modelRegistry.complete(
      model,
      {
        messages: [{
          role: "user" as const,
          content: [{ type: "text" as const, text: prompt }],
          timestamp: Date.now(),
        }],
      },
      { reasoningEffort: "low", cacheRetention: "none", sessionId: randomUUID() },
    );
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: `model error: ${detail}` };
  }

  const text = (response?.content || [])
    .filter((c) => c.type === "text")
    .map((c) => c.text)
    .join("\n");
  const parsed = parseJsonObject(text);
  if (!parsed || !Array.isArray(parsed.records)) {
    return { ok: false, reason: "invalid JSON from model" };
  }

  const byId = new Map(batch.map((r) => [r.id, r]));
  const reviewedAt = nowIso();
  let applied = 0;
  for (const item of parsed.records) {
    const rec = byId.get(String(item?.id || ""));
    if (!rec) continue;
    const type = slug(String(item?.type || ""));
    if (!TYPE_LABELS[type]) continue;
    rec.model_type = type;
    rec.effective_type = type;
    rec.workflow = item?.workflow ? slug(String(item.workflow)) : null;
    rec.reviewed_at = reviewedAt;
    applied += 1;
  }

  for (const rec of batch) {
    if (!rec.reviewed_at) rec.reviewed_at = reviewedAt;
  }

  data.last_review = reviewedAt;
  data.last_review_model = `${model.provider || "?"}/${model.id || "?"}`;
  rebuild(data);
  saveLedger(data);
  return { ok: true, reviewed: applied, total: batch.length, model: data.last_review_model };
}

function notifyEligibleWorkflows(ctx: ExtensionContext): void {
  const data = loadLedger();
  const keys = Object.keys(data.workflows)
    .sort((a, b) => data.workflows[b].record_ids.length - data.workflows[a].record_ids.length);
  let sent = 0;
  for (const key of keys) {
    if (sent >= 3) break;
    const s = checkSuggestion(key);
    if (!s.suggest) continue;
    markSuggested(key);
    ctx.ui.notify(formatSuggestion(s), "info");
    sent += 1;
  }
}

let autoReviewStarted = false;

async function maybeAutoReview(ctx: ExtensionContext): Promise<void> {
  if (process.env.SKILL_ADVISOR_AUTO_REVIEW !== "1" || autoReviewStarted) return;
  autoReviewStarted = true;

  const data = loadLedger();
  const days = Number(process.env.SKILL_ADVISOR_REVIEW_DAYS || 7);
  const last = parseDate(data.last_review);
  if (last && Date.now() - last < days * 86400000) return;

  const result = await reviewRecords(ctx, false);
  if (result.ok) {
    ctx.ui.notify(`任务记录复审完成：${result.reviewed}/${result.total} 条（${result.model}）`, "info");
    notifyEligibleWorkflows(ctx);
  }
}

export default function (pi: ExtensionAPI) {
  let lastType: string | null = null;

  pi.on("session_start", async (_event, ctx) => {
    void maybeAutoReview(ctx).catch(() => {});
  });

  pi.on("before_agent_start", async (event) => {
    const session = process.env.PI_SESSION_ID || "unknown";
    const rec = recordPrompt(event.prompt, session);
    lastType = rec ? rec.type : null;
  });

  pi.on("agent_settled", async (_event, ctx) => {
    if (!lastType) return;
    const type = lastType;
    lastType = null;
    const s = checkSuggestion(type);
    if (!s.suggest) return;
    markSuggested(type);
    ctx.ui.notify(formatSuggestion(s), "info");
  });

  pi.registerCommand("skill-advisor", {
    description: "任务统计、模型复审与建议（status/review/decline/reset/correct）",
    handler: async (args, ctx) => {
      const parts = (args || "").trim().split(/\s+/).filter(Boolean);
      const cmd = parts[0] || "status";

      if (cmd === "review") {
        ctx.ui.notify("正在用模型复审任务记录…", "info");
        const result = await reviewRecords(ctx, parts[1] === "force");
        if (!result.ok) {
          ctx.ui.notify(`复审未执行：${result.reason}`, "warning");
          return;
        }
        ctx.ui.notify(`复审完成：${result.reviewed}/${result.total} 条（${result.model}）`, "info");
        notifyEligibleWorkflows(ctx);
        return;
      }

      if (cmd === "decline") {
        if (!parts[1]) {
          ctx.ui.notify("用法：/skill-advisor decline <type|workflow>", "warning");
          return;
        }
        declineType(parts[1]);
        ctx.ui.notify(`已忽略 ${parts[1]}，30 天内不再建议`, "info");
        return;
      }

      if (cmd === "reset") {
        resetLedger(parts[1] || "");
        ctx.ui.notify(parts[1] ? `已清空 ${parts[1]}` : "已清空全部任务统计", "info");
        return;
      }

      if (cmd === "correct") {
        const [, id, type, workflow] = parts;
        if (!id || !type) {
          ctx.ui.notify("用法：/skill-advisor correct <record_id> <type> [workflow]", "warning");
          return;
        }
        const data = loadLedger();
        const rec = data.records.find((r) => r.id === id);
        const t = slug(type);
        if (!rec || !TYPE_LABELS[t]) {
          ctx.ui.notify("记录或类型不存在", "warning");
          return;
        }
        rec.model_type = t;
        rec.effective_type = t;
        rec.workflow = workflow ? slug(workflow) : null;
        rec.reviewed_at = nowIso();
        rebuild(data);
        saveLedger(data);
        ctx.ui.notify("已修正", "info");
        return;
      }

      if (cmd === "suggest") {
        if (!parts[1]) {
          ctx.ui.notify("用法：/skill-advisor suggest <type|workflow>", "warning");
          return;
        }
        const s = checkSuggestion(parts[1]);
        ctx.ui.notify(s.suggest ? formatSuggestion(s) : `暂不满足建议条件：${s.reason}`,
          s.suggest ? "info" : "warning");
        return;
      }

      const data = loadLedger();
      const typeRows = Object.entries(data.types)
        .sort((a, b) => b[1].count - a[1].count)
        .slice(0, 8)
        .map(([name, e]) => `${name}: ${e.count} 次 / ${e.sessions.length} 会话 / ${e.complexity}`);
      const wfRows = Object.entries(data.workflows)
        .sort((a, b) => b[1].record_ids.length - a[1].record_ids.length)
        .slice(0, 5)
        .map(([name, w]) => `${name}: ${w.record_ids.length} 条 / ${w.sessions.length} 会话`);
      const text = [
        typeRows.length ? `类型\n${typeRows.join("\n")}` : "暂无类型统计",
        wfRows.length ? `工作流\n${wfRows.join("\n")}` : "",
        data.last_review ? `上次复审: ${data.last_review} (${data.last_review_model})` : "尚未复审",
      ].filter(Boolean).join("\n\n");
      ctx.ui.notify(text, "info");
    },
  });
}
