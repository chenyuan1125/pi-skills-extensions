---
name: storage-audit
description: 整理目录结构并清理冗余、过期、agent 生成的临时文件与脚本产物。分三档：安全区（临时脚本/废日志/小碎渣）直接清；判定明确但不在安全区的移进暂存区（隔离，可撤回）；目录结构一键整理（直接搬，留撤回脚本）。只有目标冲突、归位有歧义、要改代码语义、涉及数据权重时才停下来问。用于"磁盘满了""哪些能删""目录太乱""agent 跑出来的垃圾清一下""这些临时脚本还要吗"。
---

# 目录规范与垃圾清理

目标三件事：**把目录整理成能一眼看懂的结构、把 agent 生成的临时文件和跑出来的产物清干净、把"该删但还没确认"的东西挪到一边而不是留在原地。** 每一步都能撤回。

## 四条铁律

1. **分三档，三档都自己动手。** 安全区直接删；判定明确的不在安全区 → 移进暂存区（隔离，不删）；目录结构按第五节**直接整理**，不留方案等人批。不要问"要不要动手"，只有第五节 5.5 列的四类硬冲突才停下来问。
2. **证据是命令输出。** 每条结论贴出产生它的命令和结果。"看着像临时文件"不算判据；写不出判据的归"大而无主"，只报不判。
3. **删之前三问**：有进程在写它吗（`lsof`）？是唯一副本吗？明天还会有人要吗？任一答不上来就不动。
4. **一切移动都可撤回。** 删除走暂存区，整理走 `git mv` 或带 manifest 的 `mv`，报告里必须附撤回命令。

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
| **A 逐字节重复** | 同大小 + 哈希相同 | 安全区外的小副本可自删；数据类重复进暂存区 |
| **B 可重建** | 有一条已存在的命令能原样重建它 | 报告（重建命令 + 耗时）；超过 1 MB 进暂存区 |
| **C 过期无引用** | 年龄门命中 + 全仓 grep 无引用 + 不在登记表 | 暂存区 |
| **D 一次性临时脚本** | 未跟踪 + 命名/结构像一次性 + 无引用 + 成批同时段出现 | 安全区（<1MB）自删，其余暂存区 |
| **E 大而无主** | 大、归属用途都看不出 | 只列，不判，问一句 |
| **F 废日志** | 已轮转/空/调试日志 + 无引用 + 无进程在写 | 安全区自删 |
| **G 小文件碎渣** | < 1 MB 且属于工具中间态/空文件/空目录 | 安全区自删 |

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

### E：agent 脚本跑出来的产物

agent 干活会在两个地方堆东西，判据不同：

| 位置形态 | 判据 | 处置 |
|---|---|---|
| `runs/`、`out/`、`output/`、`results/`、`artifacts/`、`exports/` 下带时间戳/序号的子目录 | 不被 `index.*`/`manifest.*`/`latest` 链接引用，且不是最新一次运行 | 暂存区 |
| `ckpt/`、`checkpoints/`、`gens/`、`weights/` | 不在 plan.yaml/registry/配置里登记，且没有对应的 `eval.json`/`metrics.json` 在用 | 只报账，必须人确认 |
| `logs/<name>/` 整目录 | 同名的运行目录已不存在（孤儿日志） | 暂存区 |
| `.agent_sessions/`、`.pi/`、`.cache/` 下的会话与缓存 | 超过 30 天 | 暂存区 |
| `/tmp/tmp*`、`/tmp/<自己建的目录>` | 3 天未写且 `lsof` 无命中 | 安全区 |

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

## 三、安全区：可以自己删

只有这些允许不问就删，全走暂存区，报告里单列"已清理"。硬性前提：单文件 < 1 MB、不在 git 跟踪、`lsof` 无命中。

**① 临时脚本与残留**：`*.bak`、`*.orig`、`*.rej`、`*~`、`*.old`、`.DS_Store`、`Thumbs.db`、`hs_err_pid*.log`；`__pycache__/`、`*.pyc`、`.pytest_cache/`、`.mypy_cache/`、`.ruff_cache/`；未跟踪 + 命名或结构像一次性 + 无引用的 `probe*`/`tmp_*`/`scratch*`/`diag_*`/`dbg_*`/`check_*`/`fix_*`/`try*`/`oneoff*`；`/tmp` 下自己本次会话造的目录与 3 天未写的散落 `.py`/`.sh`/`.log`。

**② 废日志**：已轮转的（`*.log.1`、`*.log.*.gz`、`*.log.old`、`*.log.<日期>`）、0 字节 `*.log`、`debug*.log`/`dbg*.log`/`trace*.log`、超过 7 天未写的 `nohup.out`、同目录已有更新同名日志且旧 >30 天未写。

**③ 小文件碎渣的两条策略**（实测小文件通常是数量大、单体小，收益靠数量）：

- **策略一，按类型清**：工具中间态 `*.tmp`/`*.temp`/`*.partial`/`*.crdownload`/`*.swp`/`*.swo`/`.nfs*`/`~$*`/残 `.lock`；0 字节文件；空目录；<1 MB 的重复小副本（每组留一份）；源码在且可重建的 `.min.js`/`.min.css`/`.map`。
- **策略二，按目录清**：先扫出小文件最密集的前几个目录：

```bash
find /path -xdev -type f -size -1048576c -not -path '*/.git/*' -printf '%h\n' \
  | sort | uniq -c | sort -rn | head -10
```

  对命中的目录整体过一遍（目录里几乎都是 <1MB 中间产物就整目录进暂存区，而不是逐个文件判断）；对 `tmp/`、`.cache/`、`__pycache__/`、`node_modules/` 这类"按设计就是碎文件"的目录直接按规则清。

  两条策略都要求「小 ≠ 废」：`src/`、`app/`、`code/` 下的小源码、配置文件、测试文件永远不删。

**0 字节不等于废**：`__init__.py`、`.gitkeep`、`.keep`、`.nojekyll`、`*.db`/`*.sqlite`、`*.lock`/`*.pid`/`*.sock` 一律不动。空目录不动挂载点，也不动 `models/`、`ckpt/`、`data/` 下等着写入的空目录。

**永远不许自删**：正在服务的主日志（`train.log`/`app.log`/`server.log` 及 `logs/` 下 >1 MB 的同类）；被 CI/README/Makefile/脚本引用的；git 已跟踪的；`data/`/`datasets/`/`models/`/`ckpt/` 下任何文件；`.jsonl` 会话与评测产物；压缩包；唯一副本；别人的目录与系统目录。

## 四、暂存区：判定明确但不进安全区的，先挪走

这是核心策略：**不要"只报告然后留在原地"，也不要"直接删"**。判定成立但不在安全区的（过期日志、过期脚本、重复副本中的多余份、孤儿产物），移进扫描根之外的隔离目录，用户确认后一键清空或一键撤回。

```bash
Q="${TMPDIR:-/tmp}/quarantine-$(basename "$ROOT")-$(date +%Y%m%d-%H%M)"
mkdir -p "$Q"
: > "$Q/manifest.tsv"
while IFS= read -r f; do
  [ -e "$f" ] || continue
  d="$Q/files/$(dirname "${f#/}")"; mkdir -p "$d"           # 保留相对路径, 防同名覆盖
  mv -- "$f" "$d/" && printf '%s\t%s\t%s\n' "$f" "$(du -sb "$d/$(basename "$f")" | cut -f1)" "$(date +%F)" >> "$Q/manifest.tsv"
done < to_quarantine.txt
```

在 `$Q/README.txt` 写三行：这是什么、怎么撤回、什么时候会清空。

```bash
# 撤回（原样放回）
while IFS=$'\t' read -r p s t; do mkdir -p "$(dirname "$p")"; mv "$Q/files/${p#/}" "$p"; done < "$Q/manifest.tsv"
# 清空（用户说"清掉"之后）
du -sh "$Q" && rm -rf "$Q"
```

规矩：
- **回收站/隔离区永远放扫描根之外**（`$TMPDIR` 或根的上层）。放进根内，下一轮 `find` 会把它当目标再搬一次，产生 `.trash/.trash` 嵌套。find 里一并 `-not -path '*/.trash*' -not -path '*/quarantine-*'`。
- 回收体积按 `manifest.tsv` 累计，不要用 `du` 前后差（隔离区若在根内，差值是负的）。
- **不进暂存区**：A 类每组保留的那份、被引用的文件、数据库、唯一副本、正在被写的、`data/`/`models/`/`ckpt/` 下的数据与权重（这些只报）。
- 隔离区超过 30 天没处理，下次审计先问"清空还是撤回"，别无限堆。
- 隔离不是删除：被隔离的文件依然能 grep 到路径（在 manifest 里），报告里要写清"已隔离，未删除"。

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
| 临时/一次性：`probe_*`、`tmp_*`、`*_old.*` | 安全区或暂存区 |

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
### 已清理（安全区，未丢数据）
| 内容 | 体积 | 条数 |
|---|---|---|
| `__pycache__` / `*.pyc` | 1.4 MB | 70 |
| `/tmp/f_*.log` | 52 KB | 10 |

### 已隔离，等你确认（未删除）
| 路径 | 体积 | 类别 | 判据 | 撤回方式 |
|---|---|---|---|---|
| data/b/val.jsonl | 3.4 MB | A | md5 7dfb… 与 data/a/val.jsonl 相同 | 见 manifest |
| runs/20260101-旧实验/ | 2.1 GB | E | 无 index 引用 + 非最新一次运行 | 见 manifest |

### 已整理，可撤回（已搬，附 manifest）
| 从 | 到 | 引用改动 | 方式 |
|---|---|---|---|
| build.sh | scripts/build.sh | 3 处已同步 | git mv |

### 必须你拍板（只报，没动）
| 路径 | 体积 | 卡在哪 |
|---|---|---|
| output/models/merged/ | 16 GB | 权重 + 3 处脚本引用，属 5.5 第 4 条 |
```

表下固定四行：**已清理合计**、**已隔离待确认合计**、**已整理条数**、**必须你拍板的（数据/权重/唯一副本）**。报告里不写"建议"二字。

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
- 分档口诀：**能重建又小 → 删；判定明确但值钱 → 隔离；改结构 → 直接搬 + 撤回脚本**。
- "没有引用"是弱证据；进安全区还要：未跟踪、<1 MB、无进程在写。
- 小文件靠数量取胜，先按目录聚一次再决定逐文件清还是整目录清。
- 隔离区放根外，体积按 manifest 累计；隔离不是删除，报告里写清状态。
- 一次只做一件事：先清安全区，再隔离，最后谈结构；别在一个动作里混三档。
