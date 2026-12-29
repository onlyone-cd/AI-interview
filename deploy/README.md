# 部署产物（对应 docs/09-云端部署记录.md）

三个文件与云主机上实际运行的一致，改完按下面顺序执行即可复现。

| 文件 | 目标路径 |
|---|---|
| `ai-interview.service` | `/etc/systemd/system/ai-interview.service` |
| `nginx-ai-interview.conf` | `/etc/nginx/sites-available/ai-interview` |
| `setup.sh` | 在服务器上执行一次即可完成安装与自检 |

## 首次部署

```bash
# 1. 装 Node 22（Ubuntu 源里是 18，没有 node:sqlite）
V=$(curl -s https://nodejs.org/dist/index.json | grep -o '"version":"v22\.[0-9.]*"' | head -1 | cut -d'"' -f4)
curl -sS -O "https://nodejs.org/dist/$V/node-$V-linux-x64.tar.xz"
tar -xf "node-$V-linux-x64.tar.xz" -C /opt
ln -sf "/opt/node-$V-linux-x64/bin/node" /usr/local/bin/node

# 2. 应用文件
mkdir -p /opt/ai-interview/{public,data}
# 上传 server.mjs / kb.mjs / roles.mjs / round-plan.mjs / spoken.mjs / auth.mjs / speech.mjs / documents.mjs / intake.mjs / env.mjs
#      package.json / package-lock.json / public/* / deploy/* 到 /opt/ai-interview
cd /opt/ai-interview && npm install --omit=dev --registry=https://registry.npmmirror.com

# 3. 环境变量（含两组 Key 与初始口令，务必 600）
#    模板见仓库根目录 .env.example；服务器上写成 /etc/ai-interview.env
#    必须包含 ADMIN_USERNAME / ADMIN_PASSWORD；绝不能有 DEV_AUTO_LOGIN
chmod 600 /etc/ai-interview.env

# 4. 装载（装 systemd + Nginx + 自检）
bash /opt/ai-interview/deploy/setup.sh
```

## 更新代码

```bash
scp server.mjs kb.mjs roles.mjs round-plan.mjs spoken.mjs auth.mjs speech.mjs documents.mjs intake.mjs env.mjs root@<IP>:/opt/ai-interview/
scp public/* root@<IP>:/opt/ai-interview/public/
ssh root@<IP> systemctl restart ai-interview
```

改了 Nginx 配置时必须**从 `deploy/` 目录**安装，不要用应用根目录下的副本：

```bash
install -m 644 /opt/ai-interview/deploy/nginx-ai-interview.conf /etc/nginx/sites-available/ai-interview
nginx -t && systemctl reload nginx
```

（上一版就是根目录留了个旧副本被优先装上，导致整站 401。）

## 注意

- **不要把真实 Key 提交进仓库**，也**不要在服务器上留第二份配置**：`setup.sh` 只读 `/etc/ai-interview.env`，`config/*.env` 不进发布包。
- **Nginx 不挂 basic auth**：管理端有账号密码登录，候选人端要发给微信小程序调接口。权限在应用层（`auth.mjs` + `requiredPermission`），别在图省事又加回 Basic。
- `setup.sh` 会删除 `/etc/nginx/sites-enabled/default`，如果这台机器上已有别的站点，先改这一行。
- 自签证书仅用于内测；正式对外必须换成正式证书。
- 后端默认只监听 `127.0.0.1`（`HOST` 环境变量），不要为了"排障方便"改成 `0.0.0.0`。
- 初始口令 `ADMIN_PASSWORD` 只用于首次建号，登录后应在「账号」页改掉。


## 语音面试与 IP 证书

应用发布包含根目录 spoken.mjs、server.mjs 及 public/ 下的语音交互脚本、样式和开场 MP3。同步更新前后端，避免旧页面使用文字提交。请在没有进行中面试时重启，当前问题尚未提交的录音校验依赖当前进程。

公网服务使用 /etc/letsencrypt/live/ai-interview-ip/ 证书，HTTP 验证目录为 /var/www/ai-acme。ai-cert-renew.timer 每六小时运行一次续期检查，成功后检查 Nginx 配置并重新加载。可用 systemctl list-timers ai-cert-renew.timer 查看下次执行时间。

```bash
/opt/ai-certbot/bin/certbot renew --cert-name ai-interview-ip --dry-run --no-random-sleep-on-renew --run-deploy-hooks --deploy-hook "/usr/sbin/nginx -t && /usr/bin/systemctl reload nginx"
```


## 可选实时语音

服务端使用 Node.js 24 及锁文件中的 ws 依赖。发布时一并更新 interview-memory.mjs、interview-context.mjs、conversation.mjs、realtime.mjs、spoken.mjs、server.mjs、package.json、package-lock.json 和 public 目录，在服务目录执行 npm ci --omit=dev。仅合并 nginx-ai-interview.conf 的 HTTPS WebSocket 路由 /api/candidate/speech/live，保留现场证书路径，nginx -t 通过后再重载。

通过服务端运行环境配置 INTERVIEW_REALTIME=1、DASHSCOPE_WORKSPACE_ID 和 DASHSCOPE_API_KEY。当前适配北京地域 qwen-audio-3.1-realtime-flash。长期密钥只供后端使用，勿写入网页、仓库或日志。缺省关闭。回退时将 INTERVIEW_REALTIME 设为 0 并在无进行中场次时重启，旧识别和播报配置需保留。

启用后，允许模型调用的场次会在面试须知显示可选项。实时语音与免按键独立勾选。连续语音会复用双向连接，启用 smart_turn_v2 判断发言边界。待机时只在本地检测人声，触发录音后带上最近约 0.6 秒的音频。上游接收当前题面、相关作答原文、已答摘要和发言音频，完整简历、标准答案和评分细则留在原业务流程。只将确认的最终转写绑定到录音；实时澄清不推进答题进度。连续模式空闲 120 秒后释放连接，下次发言再连接。六秒以内的短发言遇到连接中断可重连一次，失败或发言较长则回退原识别。旧题冲突要求刷新。每个进程最多 32 个活动实时连接，此值不代表供应商并发额度。

离线检查使用 npm test。Windows 真实联调需要 Chrome、playwright-core、PowerShell 7、中文系统语音、北京地域环境变量，在项目目录运行 node tools/interview-fault-check.mjs 390 --live。此命令会对临时面试使用合成音频并产生百炼调用费用。去掉 --live 可仅运行模拟验收。上线前需检查手机浏览器回声消除和延迟，未检测到回声消除的设备仍可点麦克风打断。


## 本场作答原文检索

发布时一并更新 interview-memory.mjs、interview-context.mjs、conversation.mjs、server.mjs 和 public 目录。启动后给 answers 增加 memory_json 可空列。文字区间及主题与原回答在同一事务内保存，旧记录在读取时构建，不改动旧评分。删除面试回答时其索引一并删除，单独清理录音时仍保留转写和索引。

连续对话按本场题面从已提交的原话中提取最多五条相关片段，结合近期摘要提供给面试官。候选人主动请求回忆时在允许调用模型的场次由模型从最多 36 条候选片段中选择编号，缺少模型时使用本地主题及关键词匹配。未提交的录音、试音和跳过题不在检索范围。普通分段模式不提供语音回忆请求。摘要、主题与数字核对仅辅助追问。核对题沿用原有追问上限和每场一次的核对限制，不参与打分。历史评分不重算。

在管理端打开面试报告，展开“本场作答摘录”，可搜索主题、题干或原话并定位对应的完整作答。录音已清理时仅显示原文。新报告的评分依据支持定位到可精确匹配的主答或追问回答。原文位置是转写中的字符区间，不能用于推断音频秒数。

本地验证可运行 node --test tests/interview-memory.test.mjs 及 node tools/interview-fault-check.mjs 1280 --memory。后者使用独立的模拟 HR 报告检查搜索及录音定位。
