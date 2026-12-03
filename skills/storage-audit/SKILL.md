---
name: storage-audit
description: 整理项目目录结构并清理冗余、过期、agent 生成的临时文件与脚本产物。三件事：目录结构一键整理（直接搬）；硬判据的重复/没用文伷直接删；需要人点头的放进待删除区，再用选择框让用户勾选。用于"磁盘满了""哪些能删""目录太乱""agent 跑出来的垃圾清一下""这些临时脚本还要吗"。
---

# 目录规范与垃圾清理

目标三件事：**把目录整理成能一眼看懂的结构、把 agent 生成的临时文件和跑出来的产物清干净、把"该删但还没确认"的东西挪到一边而不是留在原地。** 每一步都能撤回。

## 四条铁律

1. **三件事，都自己动手。** ①目录结构直接整理（第五节）；②硬判据的重复/废文件直接删（第三节）；③判据不足但价值高的 → 移进待删除区，随即用**选择框**（`ask_user_question`，multiSelect）让用户勾要删的，勾中的删、未勾的原样放回（第四节）。不要问"要不要开始"，只有 5.5 的四类硬冲突才停。
2. **证据是命令输出。** 每条结论贴出产生它的命令和结果。"看着像临时文件"不算判据；写不出判据的归"大而无主"，只报不判。
3. **删之前三问**：有进程在写它吗（`lsof`）？是唯一副本吗？明天还会有人要吗？任一答不上来就不动。
4. **删除分两种。** 硬判据（md5 重复、临时脚本、pyc、废日志）直接删，不绕回收站；软判据（过期但可能有用、无引用但体积大）进待删除区，等用户在选择框里勾。两种都不能碰第七节的黑名单。

## 一、先找热点，再谈重复

```bash
df -h                                        # 哪个挂载点吃紧
du -xhd1 /path/to/root | sort -h | tail -20  # 一级目录排序; -x 不跨文件系统
du -xhd2 /path/to/root | sort -h | tail -30  # 再下钻一层
```

八成空间在三五个目录里。先按"目录 × 体积"出结论，再决定要不要做全量哈希。

单个文件排行：

```bash
find /path -xdev -type f -size +200M -printf '%s\t%p\n' | sort -rn | head -30 \
  | numfmt --field=1 --to=iec
```

## 二、七类判据

| 类别 | 判据（必须有命令输出） | 处置 |
|---|---|---|
| **A 逐字节重复** | 同大小 + 哈希相同 | 每组留一份，其余直接删；数据类只报 |
| **B 可重建** | 有一条已存在的命令能原样重建它 | 小且能秒建 → 直接删；重造昂贵 → 待删除区 |
| **C 过期无引用** | 年龄门命中 + 全仓 grep 无引用 + 不在登记表 | 待删除区 |
| **D 一次性临时脚本** | 未跟踪 + 命名/结构像一次性 + 无引用 + 成批同时段出现 | 直接删（<1MB），其余待删除区 |
| **E 大而无主** | 大、归属用途都看不出 | 只列，不判，问一句 |
| **F 废日志** | 已轮转/空/调试日志 + 无引用 + 无进程在写 | 直接删 |
| **G 小文件碎渣** | < 1 MB 且属于工具中间态/空文件/空目录 | 直接删 |

### A：内容重复分组

```bash
find /path -xdev -type f -size +1M -printf '%s\t%p\n' | sort -rn > /tmp/sizes.tsv
cut -f2 /tmp/sizes.tsv | tr '\n' '\0' | xargs -0 md5sum 2>/dev/null | sort > /tmp/hashes.tsv
awk '{n[$1]++; p[$1]=p[$1]"  "$2} END{for(h in n) if(n[h]>1) printf "%d 份\t%s\t%s\n", n[h], h, p[h]}' /tmp/hashes.tsv
```

- 先按大小筛再哈希，省掉大半 IO。体积按 `stat` 字节算，别用 `du`。
- **每组保留哪份**：被配置/脚本引用的 > mtime 最新 > 路径更"正式"（不在 `raw/`、`archive/`、`tmp/` 下）。留的那份永远不动。
- 数据目录常见形态：`data/v1`、`data/v2` 兄弟目录的 `val/test` 完全相同；`raw/` 与处理后的副本并存；`archive/` 里老切片。这类先报账，删哪份要人定。

### B：可重建

| 路径形态 | 重建方式 |
|---|---|
| `~/.cache/pip`, `~/.cache/uv`, `~/.npm/_cacache`, `~/.cargo/registry` | 自动重建 |
| `node_modules/`, `dist/`, `build/`, `.next/`, `target/`, `coverage/`, `htmlcov/` | 项目自带构建命令 |
| `__pycache__/`, `*.pyc`, `.pytest_cache/`, `.mypy_cache/`, `.ruff_cache/` | 运行时重建 |
| `*.orig`, `*.rej`, `*.bak`, `*~`, `.DS_Store` | 不必重建，删 |
| `xxx/` 解压目录 + 同源 `xxx.tar.gz` 并存 | 重新解压；先确认哪个是交付物 |
| 非在用的 venv/conda env | 按依赖文件重建 |

判据要回答：**谁重建它、多快、删错怎么恢复**。

### C：过期

```bash
find /path -xdev -type f -mtime +180 -printf '%TY-%Tm-%Td\t%s\t%p\n' | sort -k2 -rn | head -40
grep -rIl --exclude-dir=.git --exclude-dir=node_modules --exclude='*.jsonl' --exclude='*.log' \
  -- "$(basename FILE)" /path | head
```

三条同时成立才进 C：老（默认 180 天）、没人引用、不在登记表（`Makefile`/`package.json`/`pyproject.toml`/CI/README/部署清单）。日志类先看有没有进程在写。

### D：agent 留下的临时脚本

判断顺序，从强到弱：

1. **未跟踪**：`git status --porcelain` 是 `??`，或 `git ls-files --others --exclude-standard` 能列出来。
2. **成批出现**（一次会话干完就扔的典型特征）：

```bash
git -C /path ls-files --others --exclude-standard | xargs -r -n1 dirname | sort | uniq -c | sort -rn | head
find /path -xdev -type f -newermt '-7 days' -printf '%TY-%Tm-%Td %TH\t%p\n' | sort | head -40
```

3. **命名像一次性**：

```bash
find /path -maxdepth 3 -xdev -type f \
  -not -path '*/.git/*' -not -path '*/.trash*' -not -path '*/tests/*' -not -path '*/test/*' \( \
  -name 'probe*' -o -name 'tmp_*' -o -name '*_tmp*' -o -name 'scratch*' \
  -o -name 'diag_*' -o -name 'dbg_*' -o -name 'check_*' -o -name 'fix_*' \
  -o -name 'hack*' -o -name 'oneoff*' -o -name 'test_*' -o -name 'try*' \
  -o -name '*.bak' -o -name '*.orig' -o -name '*~' -o -name '*.old' \) \
  -printf '%TY-%Tm-%Td\t%s\t%p\n' | sort
```

已知误报要人工过一眼：`tests/` 里的 `test_*.py` 是单元测试；数据目录里的 `test_extra.jsonl` 是正经数据。

4. **结构像一次性**：没有 shebang 或与扩展名不符、硬编码某台机器的绝对路径、只有一个函数且没被任何地方 import、调试语句没删干净。
5. **无引用**（反证最关键）：

```bash
f=probe_abc.py
grep -rIl --exclude-dir=.git --exclude-dir=node_modules --exclude='*.jsonl' --exclude='*.log' \
  -- "$f" /path | grep -v "/$f$"
```

会话/日志目录（`.agent_sessions/`、`logs/`）里的命中不算引用。

**反证优先，命中任一条就不算 D**：被 `Makefile`/CI/`package.json`/README/`run.sh` 引用；有 `argparse`/`--help`/shebang/测试；已在 `git ls-files` 里；在 `tests/` 下有断言。

#### D.6 处置：脚本比别的东西更该谨慎

脚本是“逻辑”，不是“碎渣”——删了没法从产物反推。所以 D 类再分三档：

| 档 | 条件（全部满足才降档） | 处置 |
|---|---|---|
| 直接删 | 未跟踪 + 命名/结构像一次性 + 无引用 + < 1 MB + 与同批文件同日生成 | `rm`，报告列文件名 + 首行注释 |
| 待删除区 + 选择框 | 有 shebang / `argparse` / `--help`；> 1 MB；被引用但引用者本身也是临时脚本；用途看不出来；成批出现 | 移走，同一轮用选择框问 |
| 归档保留 | 脚本孄出的产物还在用（这个脚本是复现它的一次性凭证）；或里面有唯一的口径/参数/数据集路径 | 移到 `scripts/archive/<YYYYmm>/`，在 `docs/` 或 README 记一行“某结论来自此脚本”，**不删** |

三条硬规矩：

1. **删前先看它造了什么。** `grep -n 'out\|save\|write\|to_json\|> ' <script>`；产物还在且没有其它来源 → 降为归档，不删。
2. **成组提问，不要一个脚本占一格。** 同批生成的（同一天、同一前缀、同一目录）合成一个选项：`probe_*.py 共 7 个 · 204 KB`，`description` 里列文件名。选择框总共只 12 个选项名额，留给大件。
3. **仓库根下的脚本默认不删。** 只要它在根目录、或有执行位（`chmod +x`）、或被 `chmod` 过，就当“有人在用”；要删只能进待删除区。

### E：agent 脚本跑出来的产物

agent 干活会在两个地方堆东西，判据不同：

| 位置形态 | 判据 | 处置 |
|---|---|---|
| `runs/`、`out/`、`output/`、`results/`、`artifacts/`、`exports/` 下带时间戳/序号的子目录 | 不被 `index.*`/`manifest.*`/`latest` 链接引用，且不是最新一次运行 | 待删除区 |
| `ckpt/`、`checkpoints/`、`gens/`、`weights/` | 不在 plan.yaml/registry/配置里登记，且没有对应的 `eval.json`/`metrics.json` 在用 | 只报账，必须人确认 |
| `logs/<name>/` 整目录 | 同名的运行目录已不存在（孤儿日志） | 待删除区 |
| `.agent_sessions/`、`.pi/`、`.cache/` 下的会话与缓存 | 超过 30 天 | 待删除区 |
| `/tmp/tmp*`、`/tmp/<自己建的目录>` | 3 天未写且 `lsof` 无命中 | 直接删 |

先列孤儿产物：

```bash
for d in runs out output results artifacts; do
  [ -d "/path/$d" ] && find "/path/$d" -maxdepth 1 -mindepth 1 -type d -printf '%TY-%Tm-%Td\t%p\n' | sort
done
find /path/logs -maxdepth 1 -mindepth 1 -type d -printf '%p\n' 2>/dev/null | while read -r d; do
  n=$(basename "$d"); find /path -maxdepth 2 -xdev -type d -name "$n" -not -path "/path/logs/*" | grep -q . || echo "孤儿日志 $d"
done
```

### F：废日志

```bash
find /path -xdev \( -name '*.log.1' -o -name '*.log.[0-9]' -o -name '*.log.*.gz' -o -name '*.log.old' \
  -o -name 'debug*.log' -o -name 'dbg*.log' -o -name 'trace*.log' \) -printf '%TY-%Tm-%Td\t%s\t%p\n' | sort
find /path -xdev -type f -name '*.log' -size 0 -printf '%p\n'
```

### G：小文件碎渣与顺手检查

```bash
find /path -xdev -type f -size -1048576c -not -path '*/.git/*' -not -path '*/.trash*' -printf '%s\t%p\n' | sort -n | head -50
find /path -xdev -type f -size -1048576c -not -path '*/.git/*' -printf '%s\n' | awk '{s+=$1} END{printf "小文件合计 %.1f MB\n", s/1048576}'
find /path -xdev -not -path '*/.git/*' -type l -exec sh -c 'test -e "$1" || echo "断链 $1"' _ {} \;
find /path -xdev -not -path '*/.git/*' -type d -empty -printf '%p\n' | head -20
```

## 三、直接删：判据硬的就删，不问

下面这些**直接 `rm -rf`**，不建回收站。硬性前提：单文件 < 1 MB（目录嵌套算总大小）、不在 git 跟踪、`lsof` 无命中。不满足任何一条 → 降级到第四节的待删除区。

**① 临时脚本与残留**：`*.bak`、`*.orig`、`*.rej`、`*~`、`*.old`、`.DS_Store`、`Thumbs.db`、`hs_err_pid*.log`；`__pycache__/`、`*.pyc`、`.pytest_cache/`、`.mypy_cache/`、`.ruff_cache/`；未跟踪 + 命名或结构像一次性 + 无引用的 `probe*`/`tmp_*`/`scratch*`/`diag_*`/`dbg_*`/`check_*`/`fix_*`/`try*`/`oneoff*`；`/tmp` 下自己本次会话造的目录与 3 天未写的散落 `.py`/`.sh`/`.log`。

**② 废日志**：已轮转的（`*.log.1`、`*.log.*.gz`、`*.log.old`、`*.log.<日期>`）、0 字节 `*.log`、`debug*.log`/`dbg*.log`/`trace*.log`、超过 7 天未写的 `nohup.out`、同目录已有更新同名日志且旧 >30 天未写。

**③ 小文件碎渣的两条策略**（实测小文件通常是数量大、单体小，收益靠数量）：

- **策略一，按类型清**：工具中间态 `*.tmp`/`*.temp`/`*.partial`/`*.crdownload`/`*.swp`/`*.swo`/`.nfs*`/`~$*`/残 `.lock`；0 字节文件；空目录；<1 MB 的重复小副本（每组留一份）；源码在且可重建的 `.min.js`/`.min.css`/`.map`。
- **策略二，按目录清**：先扫出小文件最密集的前几个目录：

```bash
find /path -xdev -type f -size -1048576c -not -path '*/.git/*' -printf '%h\n' \
  | sort | uniq -c | sort -rn | head -10
```

  对命中的目录整体过一遍（目录里几乎都是 <1MB 中间产物就整目录进待删除区，而不是逐个文件判断）；对 `tmp/`、`.cache/`、`__pycache__/`、`node_modules/` 这类"按设计就是碎文件"的目录直接按规则清。

  两条策略都要求「小 ≠ 废」：`src/`、`app/`、`code/` 下的小源码、配置文件、测试文件永远不删。

**0 字节不等于废**：`__init__.py`、`.gitkeep`、`.keep`、`.nojekyll`、`*.db`/`*.sqlite`、`*.lock`/`*.pid`/`*.sock` 一律不动。空目录不动挂载点，也不动 `models/`、`ckpt/`、`data/` 下等着写入的空目录。

**永远不许自删**：正在服务的主日志（`train.log`/`app.log`/`server.log` 及 `logs/` 下 >1 MB 的同类）；被 CI/README/Makefile/脚本引用的；git 已跟踪的；`data/`/`datasets/`/`models/`/`ckpt/` 下任何文件；`.jsonl` 会话与评测产物；压缩包；唯一副本；别人的目录与系统目录。

**④ 内容重复**（md5 相同）：每组留一份（保留被引用的、路径更浅的、mtime 更新的），其余的**直接删**；删前把保留那份的路径写进报告，方便日后复核。重复判定必须算 md5，不能只看文件名与大小。

## 四、待删除区：需要人点头的，用选择框问

分两步：先移走（不立即删，因为“可能有用”），再**立刻**在同一个回合里用选择框问。不要“移走就完了”，也不要“只报告留在原地”。

### 4.1 移入

适用：软判据成立的（过期脚本、无引用的旧实验产物、可重建但重造昂贵的缓存、旧中间 checkpoint、无引用的旧日志）。

```bash
Q="${TMPDIR:-/tmp}/trash-$(basename "$ROOT")-$(date +%Y%m%d-%H%M)"
mkdir -p "$Q"; : > "$Q/manifest.tsv"
while IFS= read -r f; do
  [ -e "$f" ] || continue
  d="$Q/files/$(dirname "${f#/}")"; mkdir -p "$d"              # 保留相对路径, 防同名覆盖
  mv -- "$f" "$d/" && printf '%s\t%s\t%s\n' "$f" "$(du -sb "$d/$(basename "$f")" | cut -f1)" "$(date +%F)" >> "$Q/manifest.tsv"
done < to_trash.txt
```

### 4.2 用选择框问

按体积降序排前 12 项，用 `ask_user_question` 提问，**每题 3 个候选项 + 1 个保留项**，最多 4 题（12 项）。

- 每项 `label`：`<名称> · <体积>`（≤ 60 字符），`description`：判据一句话（如 "md5 与 best/ 相同，无引用"）。
- 每题 `multiSelect: true`，第 4 个选项固定为「这几项都留着」（`description: 不删，原样放回`）；**不要**自己写 "Other"/"Type something."（系统会追加）。
- 超过 12 项：这轮只问最大的 12 个，剩下的留在待删除区并写进报告“下轮再问”。

按答案执行：

```bash
# 勾中的（用户选了的）
rm -rf "$Q/files/<path>"
# 未勾的：原样放回
while IFS=$'\t' read -r p s t; do mkdir -p "$(dirname "$p")"; mv "$Q/files/${p#/}" "$p"; done < "$Q/manifest.tsv"
```

用户没回（对话被打断）：全部原样放回，宁可不删。

规矩：
- **待删除区永远放扫描根之外**（`$TMPDIR` 或根的上层）。放进根内，下一轮 `find` 会把它当目标再搬一次，产生 `.trash/.trash` 嵌套。find 里一并 `-not -path '*/.trash*' -not -path '*/trash-*' -not -path '*/quarantine-*'`。
- 体积按 `manifest.tsv` 累计，不用 `du` 前后差。
- **不进待删除区**：A 类每组保留那份、被引用的文件、数据库、唯一副本、正在被写的、`data/`/`models/`/`ckpt/` 下的数据与权重（这些只报，归“必须你拍板”）。

## 五、目录规范：一键整理，搬完给撤回脚本
默认**直接搬**，不等人点头。流程固定五步：**量 → 移动表 → 自检 → 执行 → 校验**，全过程记 manifest，报告里给撤回命令。除了 5.5 的四类硬冲突，不要中途停下来征求同意。

### 5.1 根目录白名单

根下只该有：`README*`、`LICENSE`、`CHANGELOG*`、`Makefile`、`package.json`、`pyproject.toml`、`requirements*.txt`、`.gitignore`、`.github/`、以及一级目录（`src/`、`app/`、`tests/`、`docs/`、`scripts/`、`config/`、`data/`、`assets/`）。

先看根下散落了多少东西：

```bash
ls -1 /path | head -50
find /path -maxdepth 1 -xdev -type f -not -name '.*' -printf '%s\t%f\n' | sort -rn | head -30
```

根下文件超过 15 个、或出现脚本/日志/数据文件，就该整理。

### 5.2 归位表

| 散落的东西 | 建议归位 |
|---|---|
| `*.sh`、`*.py`、`*.ts` 脚本（不在 `src/` 里的） | `scripts/` |
| `*.md` 文档（`README*` 除外） | `docs/` |
| 配置：`*.yaml/*.yml/*.toml/*.ini/*.env*` | `config/` |
| 数据：`*.jsonl/*.csv/*.parquet/*.db` | `data/` 或 `datasets/` |
| 日志：`*.log` | 走废日志流程，不建目录堆着 |
| 图片/字体/示例：`*.png/*.svg/*.woff` | `assets/` |
| 临时/一次性：`probe_*`、`tmp_*`、`*_old.*` | 直接删或待删除区 |

### 5.3 同类目录合并

先查重复职责的目录：

```bash
find /path -maxdepth 2 -xdev -type d \( -name 'out*' -o -name 'output*' -o -name 'runs' \
  -o -name 'results' -o -name 'artifacts' -o -name 'exports' -o -name 'tmp' -o -name 'temp' \) -printf '%p\n'
```

三个以上同职责目录并存 → 建议保留一个（通常是 `runs/` 或 `output/`），其余合并；合并要保留 `manifest`，否则历史产物无法追溯。

### 5.4 移动前必查引用

```bash
f=build.sh
grep -rIl --exclude-dir=.git --exclude-dir=node_modules -- "$(basename "$f")" /path | grep -v "/$(basename "$f")$"
```

- 有引用 → 搬的同时同步改引用：`grep -rl -- "$old" /path | xargs -r sed -i "s|$old|$new|g"`；改完 `git diff --stat` 或 `python -m compileall -q <改过的目录>` 验一遍。引用里是路径字面量就照改，是配置值/API 路径这类**语义**引用才停下问。
- 已被 git 跟踪 → 用 `git mv`，保持历史；未跟踪 → 普通 `mv` 并记 manifest。
- 移动表按"从哪 → 到哪 → 引用改了几处 → 是否 git 跟踪"四列出，然后**直接执行**，一次搬完。

### 5.5 一键执行的边界

满足下面全部条件才自己搬；任一条不满足，那一条留到报告里问：

1. 归位唯一（命中 5.2 归位表，且只有一个目标目录说得通）。
2. 目标目录已存在或本次一并创建，且目标位置没有同名文件。
3. 引用改动只是路径字面量，改完能跑一次校验（`compileall` / `bash -n` / `node --check` 任一条）。
4. 不涉及 `data/`、`datasets/`、`models/`、`weights/`、`ckpt/`、数据库、唯一副本（这些只报）。
5. 有 manifest + 撤回脚本落地（见 204 行的撤回命令格式）。

必须停下问的只有四类：**同一文件多个合理归位**、**目标已存在同名**（要不要覆盖/改名）、**要改的是代码语义不是路径**、**涉及数据/权重/唯一副本**。

### 5.6 执行与校验

```bash
set -euo pipefail; cd /path
Q="${TMPDIR:-/tmp}/quarantine-$(basename /path)-$(date +%Y%m%d-%H%M)"; mkdir -p "$Q/files"; : > "$Q/manifest.tsv"
move(){ old="$1"; new="$2"; mkdir -p "$(dirname "$new")"
  if git ls-files --error-unmatch "$old" >/dev/null 2>&1; then git mv -- "$old" "$new"
  else mv -- "$old" "$new"; fi
  printf '%s\t%s\t%s\n' "$old" "$new" "$(date +%F)" >> "$Q/manifest.tsv"; }
# …逐条 move 老路径 新路径
```

搬完必查三件事：源路径不存在、`grep -rl "$old" /path` 只剩历史日志、`git status --short` 里只有预期的重命名。校验不过就当场撤回那一条，别把半成品状态留给用户。

报告里把这一节写成"**已整理，可撤回**"，附撤回脚本（`manifest.tsv` 反过来 mv 一遍）；不要写成"建议"。

## 六、报告格式

三段，按体积降序：

```markdown
### 已删除（硬判据，已不可恢复）
| 内容 | 体积 | 条数 | 判据 |
|---|---|---|---|
| `__pycache__` / `*.pyc` | 1.4 MB | 70 | 运行时重建 |
| `sprint4/final/` | 223 MB | 1 | md5 与 `best/` 相同 |

### 待删除区（已移走，等你勾选）
| 路径 | 体积 | 判据 |
|---|---|---|
| `runs/20260101-旧实验/` | 2.1 GB | 无 index 引用 + 非最新一次运行 |

（同一回合内已用选择框问过；用户没回则原样放回）

### 已整理，可撤回（已搬，附 manifest）
| 从 | 到 | 引用改动 | 方式 |
|---|---|---|---|
| build.sh | scripts/build.sh | 3 处已同步 | git mv |

### 必须你拍板（只报，没动）
| 路径 | 体积 | 卡在哪 |
|---|---|---|
| output/models/merged/ | 16 GB | 权重 + 3 处脚本引用，属 5.5 第 4 条 |
```

表下固定四行：**已删除合计**、**待删除区合计**、**已整理条数**、**必须你拍板的（数据/权重/唯一副本）**。报告里不写"建议"二字。

## 七、不许碰

- **在跑进程占用的文件**：`lsof +D <dir>` 或 `lsof | grep <name>` 有命中就跳过。
- **软链的目标**：先 `readlink -f`，`du -x` 不跟进去；删链子像删数据。
- **git 已跟踪的文件**：`git ls-files --error-unmatch <f>`，命中的交给代码审查或用 `git mv`。
- **人写的未跟踪文件**：有 `--help`、有 shebang、有测试、明显在用 → 只报。
- **系统与他人目录**：`/usr`、`/var/lib/docker`、`/home/<别人>`、共享盘，只给命令让人自己执行。
- **唯一副本**：A 类每组留一份，留被引用的那份。
- **正在服务的主日志与数据库**：`train.log`、`app.log`、`*.db`、`*.sqlite`、`*.lock`。

## 八、平台差异与专用工具

- GNU：`stat -c '%s %n'`、`find -printf`、`numfmt`、`md5sum`、`lsof`。
- macOS：`stat -f '%z %N'`、`md5 -r`、`find` 无 `-printf`（改 `-exec stat`）、`du -d1`、有 `trash` 就优先用。
- 有专用工具就用：`fclones`/`rmlint`/`jdupes` 找重复，`ncdu`/`dust` 看体积。没装就纯 shell，**不为这件事装依赖**。

## 九、判据速查

- 说"可删"必须能回答：谁重建它？多快？删错了怎么恢复？
- 分档口诀：**重复与垃圾 → 直接删；值钱但吃不准 → 移进待删除区并用选择框勾；结构乱 → 直接搬 + 撤回脚本**。
- "没有引用"是弱证据；进直接删还要：未跟踪、<1 MB、无进程在写、md5 重复或命名/结构均可判废。
- 小文件靠数量取胜，先按目录聚一次再决定逐文件清还是整目录清。
- 待删除区放根外，体积按 manifest 累计；选择框只问最大的 12 项，未勾的原样放回。
- 一次做四件事：先直接删 → 再待删除区+选择框 → 再整理结构 → 最后报“拍板项”。
- 脚本单独一条：删前 grep 它造了什么；产物还在就归档（`scripts/archive/<YYYYmm>/`）不删；成组出现合成一个选项。
