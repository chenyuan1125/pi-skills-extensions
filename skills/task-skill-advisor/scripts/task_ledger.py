#!/usr/bin/env python3
"""任务类型计数与小工具建议的本地台账。

仅使用标准库。台账默认位于 ~/.pi/agent/skill-advisor/ledger.json，
可用环境变量 SKILL_ADVISOR_LEDGER 覆盖。

用法:
  task_ledger.py record --type code-refactor --summary "拆分模块" --session s1 --complexity medium
  task_ledger.py check --type code-refactor --json
  task_ledger.py mark-suggested --type code-refactor
  task_ledger.py decline --type code-refactor
  task_ledger.py list
  task_ledger.py reset [--type code-refactor]
"""

import argparse
import json
import os
import re
import sys
import tempfile
from datetime import datetime, timedelta, timezone

DEFAULT_LEDGER = os.path.expanduser("~/.pi/agent/skill-advisor/ledger.json")


def now():
    return datetime.now(timezone.utc)


def ledger_path():
    return os.environ.get("SKILL_ADVISOR_LEDGER", DEFAULT_LEDGER)


def load():
    path = ledger_path()
    if not os.path.exists(path):
        return {"version": 1, "types": {}}
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict) or "types" not in data:
            raise ValueError("bad ledger structure")
        return data
    except Exception:
        # 损坏时重建，避免阻断任务
        return {"version": 1, "types": {}}


def save(data):
    path = ledger_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".ledger.", dir=os.path.dirname(path))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def safe_type(name):
    name = re.sub(r"[^a-z0-9-]+", "-", name.lower()).strip("-")
    return name or "other"


def parse_dt(value):
    if not value:
        return None
    try:
        return datetime.fromisoformat(value)
    except Exception:
        return None


def record(args):
    data = load()
    t = safe_type(args.type)
    entry = data["types"].setdefault(t, {
        "count": 0,
        "sessions": [],
        "examples": [],
        "request_ids": [],
        "first_seen": None,
        "last_seen": None,
        "complexity": "low",
        "last_suggested": None,
        "declined_until": None,
    })

    # 兼容其他写入方（如 pi 扩展）未维护 request_ids 的情况
    entry.setdefault("request_ids", [])

    # 同一请求重复调用时去重
    if args.request_id:
        rid = f"{args.session}:{args.request_id}"
        if rid in entry["request_ids"]:
            print(json.dumps({"recorded": False, "reason": "duplicate request_id", "type": t},
                             ensure_ascii=False))
            return
        entry["request_ids"].append(rid)
        entry["request_ids"] = entry["request_ids"][-50:]

    ts = now().isoformat()
    entry["count"] += 1
    entry["last_seen"] = ts
    if not entry["first_seen"]:
        entry["first_seen"] = ts
    if args.session not in entry["sessions"]:
        entry["sessions"].append(args.session)
    entry["sessions"] = entry["sessions"][-50:]

    if args.summary:
        summary = args.summary.strip()[:100]
        if summary and summary not in entry["examples"]:
            entry["examples"].append(summary)
            entry["examples"] = entry["examples"][-5:]

    order = {"low": 0, "medium": 1, "high": 2}
    if order.get(args.complexity, 1) > order.get(entry.get("complexity", "low"), 0):
        entry["complexity"] = args.complexity

    save(data)
    print(json.dumps({"recorded": True, "type": t, "count": entry["count"],
                      "sessions": len(entry["sessions"]),
                      "complexity": entry["complexity"]}, ensure_ascii=False))


def check(args):
    data = load()
    t = safe_type(args.type)
    entry = data["types"].get(t)
    threshold = int(os.environ.get("SKILL_ADVISOR_THRESHOLD", "3"))
    min_sessions = int(os.environ.get("SKILL_ADVISOR_MIN_SESSIONS", "2"))
    cooldown_days = int(os.environ.get("SKILL_ADVISOR_COOLDOWN_DAYS", "14"))

    if not entry:
        result = {"suggest": False, "type": t, "reason": "no records"}
    else:
        count = int(entry.get("count", 0))
        sessions = len(entry.get("sessions", []))
        complexity = entry.get("complexity", "low")
        reasons = []
        if count < threshold:
            reasons.append(f"count {count} < {threshold}")
        if sessions < min_sessions:
            reasons.append(f"sessions {sessions} < {min_sessions}")
        if complexity == "low":
            reasons.append("complexity low")
        last = parse_dt(entry.get("last_suggested"))
        declined = parse_dt(entry.get("declined_until"))
        if last and now() - last < timedelta(days=cooldown_days):
            reasons.append("cooldown")
        if declined and declined > now():
            reasons.append("declined")

        suggest = not reasons
        result = {
            "suggest": suggest,
            "type": t,
            "count": count,
            "sessions": sessions,
            "complexity": complexity,
            "examples": entry.get("examples", []),
            "proposed_name": args.name or t,
            "reason": "ok" if suggest else "; ".join(reasons),
        }
    print(json.dumps(result, ensure_ascii=False, indent=2) if args.json
          else ("SUGGEST" if result["suggest"] else "SKIP") + " " + result["reason"])


def mark_suggested(args):
    data = load()
    t = safe_type(args.type)
    entry = data["types"].get(t)
    if entry:
        entry["last_suggested"] = now().isoformat()
        save(data)
    print(json.dumps({"type": t, "marked": bool(entry)}, ensure_ascii=False))


def decline(args):
    data = load()
    t = safe_type(args.type)
    entry = data["types"].get(t)
    if entry:
        entry["declined_until"] = (now() + timedelta(days=30)).isoformat()
        save(data)
    print(json.dumps({"type": t, "declined": bool(entry)}, ensure_ascii=False))


def list_types(args):
    data = load()
    rows = []
    for t, e in sorted(data["types"].items(), key=lambda kv: -int(kv[1].get("count", 0))):
        rows.append({
            "type": t,
            "count": e.get("count", 0),
            "sessions": len(e.get("sessions", [])),
            "complexity": e.get("complexity", "low"),
            "last_seen": e.get("last_seen"),
            "examples": e.get("examples", [])[-2:],
        })
    print(json.dumps(rows, ensure_ascii=False, indent=2) if args.json else
          ("\n".join(f"{r['type']:24s} count={r['count']:3d} sessions={r['sessions']:2d} "
                     f"complexity={r['complexity']}" for r in rows) or "empty"))


def reset(args):
    data = load()
    if args.type:
        data["types"].pop(safe_type(args.type), None)
    else:
        data["types"] = {}
    save(data)
    print(json.dumps({"reset": safe_type(args.type) if args.type else "all"}, ensure_ascii=False))


def main():
    ap = argparse.ArgumentParser(description="任务类型台账")
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("record")
    p.add_argument("--type", required=True)
    p.add_argument("--summary", default="")
    p.add_argument("--session", default="unknown")
    p.add_argument("--request-id", default="")
    p.add_argument("--complexity", choices=["low", "medium", "high"], default="medium")
    p.set_defaults(func=record)

    p = sub.add_parser("check")
    p.add_argument("--type", required=True)
    p.add_argument("--name", default="", help="建议的 skill 名称")
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=check)

    p = sub.add_parser("mark-suggested")
    p.add_argument("--type", required=True)
    p.set_defaults(func=mark_suggested)

    p = sub.add_parser("decline")
    p.add_argument("--type", required=True)
    p.set_defaults(func=decline)

    p = sub.add_parser("list")
    p.add_argument("--json", action="store_true")
    p.set_defaults(func=list_types)

    p = sub.add_parser("reset")
    p.add_argument("--type", default="")
    p.set_defaults(func=reset)

    args = ap.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
