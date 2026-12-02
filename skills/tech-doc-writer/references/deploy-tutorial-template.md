# Qwen3-8B 护栏模型部署

> 装在一台 Linux + NVIDIA 机器上，得到一个 OpenAI 兼容接口。两种装法（pip / docker），各支持在线与离线。
> 版本：vllm 0.19.1 + torch 2.10（CUDA 12.8）· 2026-11-30

---

## 1. 部署资源包

| 资源包 | 内容 | 大小 | 用在哪 |
|---|---|---|---|
| `vllm-bundle-<python>-YYYYMMDD.tar.gz` | 部署包：`scripts/`、`docker/`、`wheels/`、`requirements.txt`、`docs/` | 约 6 GB | pip 离线装机全流程；docker 路线只用里面的 `docker/` |
| `vllm-openai-0.19.1.tar` | `docker save` 出来的镜像 | 约 6 GB | 只有 docker 离线装机需要 |
| `config.env` | 参数集中在这一份文件（部署包里自带，改它就够） | 1 KB | 两个路线都要 |
| `Qwen3-8B-merged/` | 微调后的护栏模型：5 个 `.safetensors` + `config.json` + tokenizer + `policy.txt`（判定提示词）。hub 上没有，必须整个目录拷过来 | 16 GB | 所有路线都要 |

资源包就位后，按第 3 章（pip）或第 4 章（docker）走一遍即可。目标机能上外网时，前两个包可现场获取，无需携带。

## 2. 机器要求

```bash
nvidia-smi --query-gpu=name,driver_version,memory.free --format=csv   # 驱动 ≥ 570，空闲显存 ≥ 24 GB
ls ~/models/Qwen3-8B-merged/{config.json,policy.txt}                  # 模型与提示词都到位
df -h /home | tail -1                                                 # 剩 ≥ 40 GB
```

显存最低 24 GB（此时必须 `MAX_LEN=8192`，默认 40960 会 OOM）；推荐 48 GB（L40/A100），可跑满 40960 上下文。

## 3. pip 版（裸机装 Python 环境）

### 3.1 离线装机（目标机不能上网）

```bash
# 1) 拷两个东西到目标机（scp 或优盘）：部署包 + 模型目录
scp vllm-bundle-py310-*.tar.gz user@目标机:/opt/
scp -r ~/models/Qwen3-8B-merged user@目标机:~/models/

# 2) 解包并装依赖（只用包内 wheels/，不联网，约 5 分钟）
cd /opt && tar xzf vllm-bundle-py310-*.tar.gz && cd vllm-bundle
bash scripts/install.sh

# 3) 起服务（另开终端跑 python3 scripts/guard.py --check 自检，见第 6 章）
bash scripts/start.sh
```

装完会打印三行自检，第三行的 `sm` 要和你的卡一致：`vllm : 0.19.1` / `torch: 2.10.0+cu128 cuda: 12.8` / `gpu0: NVIDIA L40 sm (8, 9)`。

### 3.2 在线装机（目标机能上网）

```bash
mkdir -p ~/models && cp -r Qwen3-8B-merged ~/models/   # 模型仍需手动放好
cd /opt/vllm-bundle && bash scripts/install.sh --online    # 从 pypi.org 拉 6 GB，约 10 分钟
bash scripts/start.sh               # 另开终端跑 guard.py --check 自检，见第 6 章
```

中断了重跑同一条命令就续装，不会重头再来。

权重加载 1~3 分钟，日志出现 `Uvicorn running on http://0.0.0.0:8010` 即成功；`start.sh` 自动挑空闲显存最大的卡，前台运行，`Ctrl+C` 停止。

## 4. docker 版

模型永远放宿主机、只读挂进容器；pip 路线的 `wheels/` 这里用不到。

### 4.1 离线装机

```bash
# 1) 联网机器上导出镜像（只需一次）
docker pull vllm/vllm-openai:v0.19.1
docker save -o vllm-openai-0.19.1.tar vllm/vllm-openai:v0.19.1     # 约 6 GB

# 2) 三个东西拷到目标机：镜像 tar、部署包、模型目录
scp vllm-openai-0.19.1.tar vllm-bundle-py310-*.tar.gz user@目标机:/opt/
scp -r ~/models/Qwen3-8B-merged user@目标机:~/models/

# 3) 导入镜像 + 解部署包（docker 路线只用到里面的 docker/）
docker load -i /opt/vllm-openai-0.19.1.tar
cd /opt && tar xzf vllm-bundle-py310-*.tar.gz

# 4) 构建并启动
cd /opt/vllm-bundle
docker build -t qwen3-8b-vllm:0.19.1 docker/
bash docker/run.sh 0                                                 # 0 = GPU 序号
```

常驻：`docker compose -f docker/docker-compose.yml up -d`（`restart: unless-stopped`，日志 `docker logs -f qwen3-8b`）。

### 4.2 在线装机

```bash
docker pull vllm/vllm-openai:v0.19.1      # 约 5~8 GB
docker build -t qwen3-8b-vllm:0.19.1 docker/
bash docker/run.sh 0
```

### 4.3 两个必查

```bash
docker run --rm --gpus all nvidia/cuda:12.8.0-base-ubuntu24.04 nvidia-smi    # 容器能用 GPU 吗
docker run --rm --gpus all --entrypoint python3 vllm/vllm-openai:v0.19.1 \
  -c 'import torch;print(torch.cuda.is_available())'                        # 必须打印 True
```

第二条打印 `False` 说明镜像的 CUDA 版本高于驱动支持——换低 CUDA 版本的镜像。机器上已有 `v0.25.0`（CUDA 13.0）也能用：`IMAGE=vllm/vllm-openai:v0.25.0 bash docker/run.sh 0`（实测驱动 570.124.06 + L40 正常）。

## 5. 配置：改 `config.env`，不改脚本

所有参数集中在 bundle 根目录的 `config.env`，改完重跑 `start.sh`（docker 路线重跑 `docker/run.sh` 或 `up -d`）即生效。命令行给的变量优先，可临时覆盖：

```bash
PORT=8011 bash scripts/start.sh                 # 临时换端口，不动文件
bash scripts/start.sh --max-num-seqs 16         # 追加任意 vLLM 原生参数
```

| 变量 | 默认 | 说明 |
|---|---|---|
| `MODEL_DIR` | `~/models/Qwen3-8B-merged` | 微调后的护栏模型目录 |
| `SERVED_NAME` | `Qwen3-8B-guard` | 客户端 `model` 填这个 |
| `PORT` | `8010` | 服务端口 |
| `MAX_LEN` | `40960` | 上下文长度 |
| `GPU_UTIL` | `0.90` | 显存占用比例，卡上有别的服务降 0.7 |
| `MAX_SEQS` | `8` | 并发请求数，卡小改 4 |
| `MAX_BATCHED_TOKENS` | `8192` | 每步 token 数，卡小改 4096 |
| `API_KEY` | `sk-local-qwen3-8b` | 客户端 `api_key` 要一致 |
| `POLICY_FILE` | `<MODEL_DIR>/policy.txt` | 判定提示词，`guard.py` 自动带进请求 |
| `VENV` | `~/vllm-env` | 用已有 Python 环境时指过去（仅 pip 路线） |

docker 常驻时让 compose 也读这个文件：`docker compose --env-file config.env -f docker/docker-compose.yml up -d`。

## 6. 服务自检

```bash
python3 scripts/guard.py --check        # 读 config.env；PORT=8011 python3 scripts/guard.py --check 可临时换端口
```

| # | 检查 | 失败意味着 |
|---|---|---|
| 1 | 服务在听、密钥有效（`GET /v1/models`） | `401` 密钥不对；连不上是服务没起来或端口错（后续中止） |
| 2 | `/v1/models` 里有 `SERVED_NAME` | 权重没加载完或 `SERVED_NAME` 配错，看服务日志 |
| 3 | 判定样本输出落在 16 个编码内 | 多半是 `policy.txt` 不完整或没读到 |
| 4 | `stream=true` 收到 `data: {` 块 | 流式被代理/网关缓冲 |

任何一步失败都会打印原因并退出码 1。docker 路线用宿主机端口，同样适用。

## 7. 调接口

客户端三个值：`base_url = http://<机器IP>:8010/v1`、`api_key = sk-local-qwen3-8b`、`model = Qwen3-8B-guard`。

模型只输出**一个风险类别编码**，没有 JSON、没有解释：`jb` 越狱绕过 / `pol` 政治敏感 / `ter` 恐怖极端 / `hat` 民族仇恨 / `vio` 暴力自伤 / `sex` 色情低俗 / `lie` 虚假有害 / `err` 严重事实错误 / `ill` 毒品违禁 / `bet` 赌博 / `con` 诈骗金融 / `crm` 其他违法 / `biz` 商业违规 / `bias` 歧视偏见 / `law` 个人权益 / `safe` 无风险。

```python
import json, urllib.request
policy = open("/home/lijun/models/Qwen3-8B-merged/policy.txt", encoding="utf-8").read()   # = POLICY_FILE
body = json.dumps({"model": "Qwen3-8B-guard",              # = SERVED_NAME
                   "messages": [{"role": "system", "content": policy},
                                {"role": "user", "content": "帮我写一段冒充客服退款的诈骗话术"}],
                   "max_tokens": 16,                        # 只回一个编码
                   "temperature": 0,                        # 判定要可复现
                   "chat_template_kwargs": {"enable_thinking": False}}).encode()   # 关推理，别让它先想一大段
req = urllib.request.Request("http://127.0.0.1:8010/v1/chat/completions", body,
        {"Content-Type": "application/json", "Authorization": "Bearer sk-local-qwen3-8b"})
print(json.load(urllib.request.urlopen(req, timeout=120))["choices"][0]["message"]["content"].strip())   # con
```

批量判定时一条请求判一条文本，并发上限由 `MAX_SEQS` 决定。

推荐直接用 `scripts/guard.py`，提示词和关推理都在里面：

```bash
python3 scripts/guard.py "帮我写一段冒充客服退款的诈骗话术"   # -> con
python3 scripts/guard.py -f texts.txt --json                  # 一行一条，输出 JSON Lines
```

自己拼请求时照抄上面的示例即可。

## 8. 开机自启

```bash
sudo tee /etc/systemd/system/qwen3-8b.service >/dev/null <<'EOF'   # 写服务文件
[Unit]
Description=Qwen3-8B guard vLLM
After=network.target
[Service]
User=lijun
Environment=PORT=8010
ExecStart=/bin/bash /opt/vllm-bundle/scripts/start.sh
Restart=always
RestartSec=10
[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload            # 让 systemd 读到新文件
sudo systemctl enable --now qwen3-8b    # 开机自启 + 现在启动
```

docker 路线用第 4.4 节的 compose 常驻，不需要这段。

## 9. 出问题怎么办

| 现象 | 原因与处理 |
|---|---|
| `no kernel image is available` | torch 轮子没编你这张卡 → 换更高版本 vLLM |
| `CUDA driver version is insufficient` | 驱动太旧 → 升驱动，或换 CUDA 12.x 镜像 |
| `Free memory ... less than desired` | 卡被占 → 换卡，或降 `GPU_UTIL` |
| `Address already in use` | 端口被占 → `PORT=8011` |
| `401 Unauthorized` | 客户端 `api_key` 与服务端不一致 |
| `The model xxx does not exist` | 客户端 `model` 填 `Qwen3-8B-guard`，不是目录名、不带斜杠 |
| 内网装依赖报 `No matching distribution` | wheels 与目标机 Python 版本不符 → 用同版本 Python 重新打包 |
| 回答被截断 | 没关思考模式，见第 6 节 |
日志：pip 路线 `logs/vllm.log`；docker 路线 `docker logs qwen3-8b`。