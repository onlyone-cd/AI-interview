# 配置说明

密钥分成两个文件，互不覆盖，改错一个不会连带影响另一个。

| 文件 | 作用 | 里面放什么 |
| --- | --- | --- |
| `config/llm.env` | 大模型 | `LLM_PROVIDER`、`DEEPSEEK_API_KEY`、`DEEPSEEK_MODEL` |
| `config/speech.env` | 语音 | `SPEECH_ASR_*`、`SPEECH_TTS_*` |

## 加载顺序

服务启动时按以下顺序读取，**已存在的同名变量不会被后面的覆盖**，所以系统环境变量优先级最高：

1. `config/llm.env`
2. `config/speech.env`
3. `.env`（可选，放本地临时覆盖）

服务器上由 systemd 通过 `/etc/ai-interview.env` 注入，该文件内容是上面两个文件的合并版，权限 600。

## 两个 Key 的区别

- **DeepSeek Key**（`sk-` 开头）：只管文字。出题、追问、评分、简历解析、JD 解析走它。
- **硅基流动 Key**（`pk-` 开头）：只管声音。说话转文字、文字转语音走它。

两者可以只配置其中一个：没有 DeepSeek Key 时退化为固定题库 + 规则评分；没有语音 Key 时前端退化为浏览器识别/播报，仍然可以打字作答。

## 不要把密钥写进这些地方

- `public/` 下任何前端文件（浏览器可见）
- 提交到 git 的文件（`.gitignore` 已排除 `config/*.env` 和 `.env`）
- 数据库、日志、接口返回体（服务端已对 `sk-` 前缀做脱敏）

## 服务器上的改法

```bash
sudo nano /etc/ai-interview.env     # 改完保存
sudo systemctl restart ai-interview
sudo systemctl status ai-interview --no-pager
journalctl -u ai-interview -n 30 --no-pager
```
