# pi-NapCatQQ 机器人

以 [pi](https://github.com/earendil-works/pi)（coding agent）为大脑、[NapCatQQ](https://github.com/NapNeko/NapCatQQ)（OneBot 11 协议）为连接，跑在 QQ 上的机器人。

```
QQ 群/私聊 ──► NapCatQQ（OneBot 11 正向 WebSocket :3001）
                    │
        bot 桥接服务（src/main.ts）
                    │ 每条消息 spawn pi；新记忆使用受控上下文，旧模式可续接 session
                    ▼
            pi coding agent（沙箱目录 sandbox/）
```

## 功能与安全

- **定位**：知识服务型助手——答疑解惑、信息输出、知识总结、建议提供；不涉及 coding，无 shell/文件工具。
- **能力**：通过 `--tools` 限制模型可用工具，不开放任意 shell/文件工具；未接管的旧模式还提供名册、课表、任务等扩展，实际白名单见 `src/runner.ts`。启用新记忆的问答只开放联网、时间和受限记忆工具，不开放旧记忆、任意群日志及跨域发送工具。扩展代码本身仍在当前系统用户权限下运行，工作目录不等于操作系统沙箱。`web_read` 单页正文上限 50000 字，超出截断并标注；可在 `config.json` 的 `web.maxTextChars` 调整。
- **文件读取**（`src/attachments.ts` + `src/docparse.ts`）：发来的文件先转成文本再交给 pi（pi 的附件只认图片与文本，二进制文档必须先取文）。
  - 纯文本（txt/md/csv/json/yaml/xml/ini/字幕等）：原样读，UTF-8 / GBK / UTF-16 自动识别。
  - PDF：调 `pdftotext` 取文，分页处插入页码标记；扫描件提取不到文字时如实回复，不编内容。
  - Word / Excel / PPT（docx/xlsx/pptx）：本地解压 OOXML 取文——Word 标题转 Markdown 标题、表格同一行用制表符对齐；Excel 多工作表分别列出、日期序列号还原成日期；PPT 按页分块。
  - 图片走多模态直接看；压缩包、音视频、旧版 doc/xls/ppt 会如实回复读不了（并提示另存为 docx/pdf）。
  - 上下文闸门：单文件文本上限 30000 字、单条消息 60000 字、单条消息最多 5 个文件（超出截断或拒绝，参数在 `config.json` 的 `files`）。
- **权限（说话层）**：只认 QQ 号（`config.bot.owner`，配置里指定），与任何群身份无关；主人的指令绝对优先，其他人仅可提问。
- **触发规则**：私聊仅白名单（`bot.whitelist`）触发；群聊任何人 @ 机器人即可（真 at 或文本 @ 均可，光 @ 不说话也会回应）。
- **人设**：`sandbox/.pi/SYSTEM.md`（企鹅主任），改动后下一条消息自动生效。首次使用从 `sandbox/.pi/SYSTEM.example.md` 复制并改成你自己的。
- **群管-反刷屏**（`src/antispam.ts`，机械判定不经 LLM）：同群相同文本 90 秒内出现 ≥3 次（含单人连发与多人跟风）→ 自动撤回除最先一条外的全部消息，并输出"本群禁止刷屏行为"。院长消息参与计数但豁免撤回。注意 QQ 平台限制：管理员无法撤回其他管理员/群主的消息（撤回失败会记日志）；要完全覆盖需 bot 为群主。参数在 `config.json` 的 `antispam`。
- **课表查询**（所有人可用，`schedule/zf.ts`）：发"课表/今天课表/明天课表/后天课表/本周课表"，直答"节次+课程+教室+老师+开始时间"。只读查询，无法经此改动任何东西；登录凭据在脱敏清单中，任何回复都不会出现。自动登录教务系统（RSA 加密，无需验证码），按周次拉取（服务端解析单双周），缓存 6 小时。配置在 `config.json` 的 `jw`。
- **旧长期记忆**（未纳入新系统保护的范围仍使用 `memory/long-term/<QQ>.jsonl`，仅院长可写）：院长说"记住X"→ pi 调 `remember` 工具永久保存；每次对话自动把本人条目附在消息前；`recall` 查、`forget` 删（删前复述确认）。每人独立档案，只注入本人的对话；记忆内容不能改变权限规则。
- **旧会话上下文**（新记忆未接管的范围）：5 分钟滚动窗口（`config.memory`）——窗口内续接同一 pi 会话（完整上下文）；过期后旧窗口惰性压缩成 ≤300 字摘要带入新窗口（只在实际有人回来时才花这次调用，窗口过小 <1KB 不压缩），归档 24h 后清理。**私聊按用户隔离，群聊按群共享上下文**：同群所有成员的提问与回复写入同一会话（`memory/group-<群号>.jsonl`），彼此可见；正常模式与娱乐模式回复时都会把群里最近的聊天记录（`memory/group-chat/`）附进提示词，bot 能看到大家正在聊什么（娱乐模式被 @ 接话和主动插话都带，只 @ 不说话时也有据可依）。同一上下文（私聊=用户、群聊=群）串行处理。
- 超长回复自动分片；群聊回复以「聊天记录」卡片发送（send_forward_msg，单条）；单次处理超时 240 秒自动终止。
- **统一走模型**：模型管理、娱乐模式开关、记忆开关、课表查询等对话都进入 pi，由模型按需调用 `model_manage` / `mode_manage` / `memory_manage` / `schedule_query` 等工具；桥接只保留触发门控、反刷屏和工具执行，不再做关键词拦截或本地代答。
- **娱乐模式表情包**（`src/stickers.ts` + `src/gate.ts`，仅娱乐模式群）：院长说「开启/关闭娱乐模式」控制某个群（由模型调用 `mode_manage` 工具，桥接不再做关键词拦截）；开启后 bot 会像普通群友一样主动接话（概率门控）并按协议回图。图片放 `stickers/`，清单写 `stickers/manifest.json`——每条填 `id`、`file`、`name`、`description`（模型只看到 id、名称和场景描述，按聊天意图挑 ID，桥接校验后发送原文件字节）。支持 PNG、JPG/JPEG 和 GIF（单文件 ≤ 8 MiB）；新增素材跑 `npm run stickers:sync`——扫描 `stickers/` 把未登记的图片自动补进清单（名称取文件名、描述留空可后补），并列出运行时会被静默忽略的坏条目；或跑 `npm run stickers:watch` / 双击仓库根目录的 `sync-stickers.bat` 常驻监听，图片放进 `stickers/` 就自动登记。清单每次接话重新读取，改清单、换素材无需重启；同一个 ID 10 分钟内不重复，刚发过图 60 秒内不再连发；文件缺失、清单损坏或图片被拒时自动回退纯文字。回复同时有文字和贴切的图时，会按 `media.stickerOnlyProbability`（默认 0.3）偶尔丢字只发一张图；纯图发送失败会回退刚丢弃的文字。

### 娱乐模式：看图与表情理解

- 娱乐群**新收到的图片**会在后台生成视觉摘要，再按消息 ID、发送者合并进上下文；先发图，再 `@qb 怎么样` 也可以看到摘要。识别与回话分开，不会因为识别完成就自动发言，原有概率门控不变。提问时最多等近期本人图片 12 秒，超时如实标为待识别，后台继续处理。
- 当前消息或显式引用里的图片仍附原图给模型；只在下载成功后标注“附件可查看”。下载失败、队列满、超时及数量限制都有明确标记，不假装看过。图片单张最多 8 MiB，每消息最多处理 3 张；CDN 下载限定腾讯图片域名，校验格式、大小及重定向。
- QQ `face` 保留平台给出的名称（例如 `/散味儿`），没有名称则保留 ID，不猜含义。`mface` 保留名称并作为图片识别。Unicode emoji 保留原字符、重复、肤色和组合，给常见符号追加有限文字提示；未知符号保持原样。
- 表情包摘要区分**画面、配字、可能语气和不确定性**，不编造未知梗，不把梗图当作发送者真实情绪。GIF 目前只保证静态帧理解，**没有完整动画理解或多帧抽取**。
- 图片识别通过现有 pi/模型服务进行，**不是本地视觉推理，原图会发送到配置的模型服务**。摘要落在 `memory/group-chat/` 原消息对应的日志中，沿用 3 天日志清理；临时图片约 1 小时清理，群内内容哈希缓存最多 256 项、1 小时有效。关闭娱乐模式取消未完成的识别；新上下文会排除收到撤回通知的消息，但不会物理删除已有日志或旧会话副本。
- 只处理开启娱乐模式后收到的新图，**不回扫旧图**。正常/娱乐模式近期上下文双向隔离，只注入明确标记为本模式的发言；旧的未标记记录不自动注入。使用独立 `memory/mode-v2-normal-group-<群号>.jsonl` / `mode-v2-ent-group-<群号>.jsonl` 会话，不读取或摘要旧混合会话，旧文件保留不删除。

配置可选（配置变更需重启桥接，不影响 `modes.json` 的群开关）：

```json
"entertainment": {
  "replyFrequency": 0.3,
  "media": {
    "enabled": true,
    "model": "deepseek-flash",
    "stickerOnlyProbability": 0.3
  }
}
```

`media.enabled` 默认 `true`，设为 `false` 关闭后台识别，不影响 @/引用时直接附图；`media.model` 可填模型别名或 pi 规格，不填跟随当前对话模型。模型必须真正支持图片；仅在配置里声明 `image` 并不能保证远端支持。后台无工具、无会话，单 worker，最多排队 24 张，单次模型调用 45 秒、入队总截止 90 秒；交互优先，明确的抢占最多重试一次。

`media.stickerOnlyProbability` 默认 `0.3`，夹在 `0~1`：娱乐模式回复同时解析出文字和可用表情包时，按该概率丢弃文字、只发那张图；本来就没有文字的纯图回复不受影响。丢字前会先确认图片可读，纯图发送被 API 拒绝或失败时立刻回退发送刚丢弃的文字，不会出现文字丢了、图也没发出去的情况；命中纯图时群聊历史和冷却记账按原有纯图路径处理。

```bash
npm run selftest:media  # 合成图片、模拟模型和假 OneBot，不连接真实 QQ
npm run probe:vision   # 使用真实配置模型，只发送本地生成的几何图，不发送群聊图片
```

### 娱乐模式：语音回复（MiniMax TTS / fish.audio）

- 娱乐群里**纯文字的回复**有一部分会改发 QQ 语音（`record` 段）：缺省走 MiniMax T2A v2（`POST {baseUrl}/v1/t2a_v2`，返回 hex 音频），`tts.provider` 设为 `fish` 时改走 fish.audio（`POST {baseUrl}/v1/tts`，返回音频二进制，可用 `tts.proxy` 走本机 socks5）。带表情包或图片的回复保持原样，不转语音；普通模式、私聊完全不受影响。
- 触发条件同时满足才转：目标群在娱乐模式列表、`tts.enabled` 为 `true`、按 `probability`（默认 `0.35`）随机命中、文本可朗读。
- 文本过滤：`1 ~ maxChars`（默认 80）字、单段不换行、最多两个句末标点；含代码/反引号、URL、`@`、图片或表情包标记、表格/框线/统计面板符号、符号占比过高的文本都不转，照常发文字。
- 合成超时 30 秒；音频只在内存里以 `base64://` 发送，不长期落盘（NapCat 明确拒绝内联时才写 `os.tmpdir()` 临时文件重试一次，发送后立即删除）。任何一步失败（超时、非 2xx、状态码非 0、空音频、发送被拒）都**安静降级为原来的文字回复**，不会丢消息、不会抛未捕获异常。日志只记字数、模型、音色和耗时，不记文本全文与密钥。

配置可选（缺 `tts` 段或 `enabled` 不为 `true` 时功能关闭，配置变更需重启桥接）：

```json
"entertainment": {
  "tts": {
    "enabled": true,
    "provider": "minimax",
    "proxy": "",
    "apiKey": "configure yourself: 语音合成密钥（仅本机 config.json，不要提交）",
    "baseUrl": "https://api.minimaxi.com",
    "model": "speech-2.8-turbo",
    "voiceId": "female-shaonv",
    "speed": 1,
    "vol": 1,
    "pitch": 0,
    "probability": 0.35,
    "maxChars": 80,
    "format": "mp3",
    "allowOthers": false
  }
}
```

`apiKey` / `baseUrl` 缺失时功能保持关闭，不影响现有文字回复。

```bash
npm run selftest:tts       # mock fetch 与发送函数，不调用真实 TTS、不发真实 QQ 消息
npm run selftest:tts-fish  # 假 TTS 与本机 socks5/TLS 假服务，不联网、不上传
```

### 娱乐模式：让 bot 用语音说（`voice_send` 工具）

除了上面的随机概率钩子，模型还能被**明确要求**时主动发语音：在娱乐模式群里 @ 它说"用语音把课表念一遍""这段话用语音发""你念给我听"，它理解意图后调用 `voice_send`，桥接合成 mp3 并以 `record` 段发到当前群；语音就是这一轮的回复，发完不再补发任何文字或表情包（模型即使回了「好」也会被桥接丢掉）。

- 工具参数：`text`（必填，要朗读的纯口语文字）、`voice`（可选，中文音色名或 voice_id）。桥接还会再清洗一遍 Markdown、代码块和链接；清洗后为空就拒绝。
- 可用性：**只有娱乐模式群**可用。普通模式群、私聊调用时返回"只有娱乐模式群可以发语音"，不影响正常文字回复。
- 权限：默认只有院长和 `bot.whitelist` 里的用户能让 bot 发语音，其他人会得到"仅院长可指定语音"。想让群里其他人也能指定，把 `entertainment.tts.allowOthers` 设为 `true`（可选字段，缺省 `false`；不影响概率钩子）。
- 长度：工具单独限 200 字（`tts.maxChars` 仍是概率钩子的短句阈值），超了返回提示让模型压缩后重试。
- 音色白名单（中文名或 id 都可以，未命中静默回退 `tts.voiceId`，不会把编造的 id 发到接口）：

  | 中文名 | voice_id | 中文名 | voice_id |
  | --- | --- | --- | --- |
  | 少女 | female-shaonv | 青涩青年 | male-qn-qingse |
  | 御姐 | female-yujie | 精英青年 | male-qn-jingying |
  | 成熟女性 | female-chengshu | 霸道青年 | male-qn-badao |
  | 甜美 | female-tianmei | 青年大学生 | male-qn-daxuesheng |
  | 萌女童 | lovely_girl | 男童 | cute_boy |

- 失败降级：`tts.enabled` 不为 `true`、缺少 `apiKey`/`baseUrl`、合成失败、发送失败或本轮已取消时，工具返回 `ok:false` 和简短原因，模型照常用文字回答；不会重复发送，也不会抛未捕获异常。
- 桥接路由：工具把 `text`/`voice` 提交给桥接开在 `127.0.0.1` 随机端口的回环通道（`/voice-send`），凭据是每轮临时签发的随机 token；身份（会话、群号、发起人 QQ）由桥接绑定，模型无法指定发到别的群。

```bash
npm run selftest:voice  # mock fetch + 假 OneBot；不调用真实 TTS、不发真实 QQ 消息
```

### 娱乐模式：被戳一戳（poke）

娱乐模式群里被群友「戳一戳」时，bot 会按对方戳的频率决定回不回应、回应多重。判定复用 `modes.json` 的娱乐模式群列表，不额外引入模式开关；私聊、普通模式群、用户之间互戳都不响应（只有 `target_id` 是机器人自己才算「戳我」）。

按「同一用户在同一群的滚动窗口（`windowMs`，默认 10 分钟）内被戳次数」分三档降级：

- **冷档**（窗口内 0~1 次）：按 `coldProbability`（默认 `0.6`）回应。命中后再按 `pokeBackProbability`（默认 `0.5`）掷一次：命中则**只回戳对方一下**（NapCat `send_poke`，参数为群号与戳机器人的人），不发消息、不写群聊历史；未命中才走原有文字回复。
- **温档**（`warmAt` 到 `hotAt - 1` 次，默认 2~3 次）：按 `warmProbability`（默认 `0.3`）做轻回应；命中后**只回戳**，不发文字、不发语音。回戳失败只记日志，不会回退文字。
- **热档**（≥ `hotAt` 次，默认 4 次）：完全不回应并静默，同时让该用户在该群进入 `silentMs`（默认 30 分钟）的**安静期**；安静期内该用户在本群戳都不回应，该用户在其他群仍按各自窗口正常判定，安静期结束后本群窗口重新计数。
- 每个用户在每群**首次被戳仍必回一次**（允许走文字，并计入窗口）；但如果这次已经落在热档或安静期内，仍然不回应。
- 群级冷却 `groupCooldownMs`（默认 60 秒）保留并优先于以上所有判定：同一群冷却期内不回应任何人的戳，冷却期内的跳过也不消耗「首次必回」。
- 冷档回戳失败（API 返回非 `ok`、`retcode` 非 0 或连接异常）只记一条带群号和用户号的日志，随后回退到文字回复，保证戳了至少有个回应。
- 文字回复走现有 pi 通道和当前模型（无工具、无会话），提示词要求一句话、口语、简短并贴合群里的调性；输出按 `maxChars`（默认 40）在标点处截断。TTS 与 `voice_send` 行为不变。
- 模型失败、超时（`timeoutMs`，默认 20 秒）或输出为空时改发 `fallbackText` 本地短句：不抛错、不刷屏、不影响同群其他消息，群里也不会出现任何调试信息。
- 「首次」、滚动窗口与安静期都只记在桥接进程内存里，**重启后重置**：重启后该用户在该群的下一次戳会再触发一次必回。模式切换会像其他回合一样取消尚未发出的 poke 回复。

配置可选（缺 `poke` 段时按默认值启用；`enabled: false` 关闭；配置变更需重启桥接）：

```json
"entertainment": {
  "poke": {
    "enabled": true,
    "coldProbability": 0.6,
    "warmProbability": 0.3,
    "pokeBackProbability": 0.5,
    "warmAt": 2,
    "hotAt": 4,
    "windowMs": 600000,
    "silentMs": 1800000,
    "groupCooldownMs": 60000,
    "timeoutMs": 20000,
    "maxChars": 40,
    "fallbackText": "哎哟，戳我干嘛，有话直说呗。"
  }
}
```

校验规则：概率字段夹在 `0~1`；`windowMs`、`silentMs`、`warmAt`、`hotAt` 必须是正整数，`hotAt` 必须大于 `warmAt`；不合法（负数、0、小数、NaN、阈值颠倒）一律回落默认值，不抛错；`groupCooldownMs` 允许 `0`（关闭群冷却）。

```bash
npm run selftest:poke       # 冷/温/热三档、窗口过期、本群安静期、群冷却优先、首次必回 + 假 OneBot
npm run selftest:poke-back  # 冷/温档回戳形态、概率夹取、失败回退、不写群聊历史；不连接真实 QQ
```

### 模式切换与内部协议隔离

- 每轮回复固定接收时的模式；真正切换模式后，取消该群仍在生成、排队或摘要中的旧任务。即使随后切回，旧任务也不复活。主动插话、分片发送、图片失败后的文字回退也会复核任务是否仍有效，不影响其他群或私聊；重复设置同一模式不会误取消任务。
- 已经提交给 QQ 的发送请求无法撤销，也无法保证停止切换前已执行的工具副作用。防护保证的是：切换后不再新提交旧回复、分片或回退。普通主动接话/问答在返回模型结果后都会检查这一边界。
- 正常模式明确使用普通答复，严格识别到完整内部 `{ "text": "...", "sticker": null }` 协议时只发正文，空正文用简短文字兜底，不发内部 JSON、不发素材图。如果用户明确要求 JSON/代码原文，或输出是其他业务 JSON，则保持原样。异常协议会话会移到 `memory/archive/protocol-...`，新问答不再继续或摘要这份会话。
- 自动注入的机器人历史及 `chat_digest` 工具会去掉严格内部协议，仅保留实际正文；用户消息不改写。旧记录、旧模型会话保留在本地，不在升级时删除。

```bash
npm run selftest:modes  # 模式快照、来回切换、主动插话、迟到附件/摘要、协议防漏
```

## 与本机个人助手的通信桥

`tell_guga` 保留：管理员可以把自己的个人助手接到这台桥上，让院长在 QQ 里带话。仓库**没有**预填好的助手地址，也没有默认端口。要接上，在本机 `config.json` 里 **configure yourself**。

### 怎么指向你自己的个人助手

1. 复制 `config.example.json` 为 `config.json`（该文件已被 git 忽略）。
2. 把 `bridge.personalAgent.enabled` 设为 `true`，`endpoint` 写成你自己的助手在本机监听的发送地址，例如 `http://127.0.0.1:8787/api/send`。`8787` 只是示例端口，不是项目自带的服务。
3. 地址必须是回环：`127.0.0.1`、`localhost` 或 `::1`。其它主机桥接不会 POST，留言会改落信箱。
4. `mode` 用 `agent`（动手）或 `chat`（只问答），缺省 `agent`。`timeoutMs` 默认 2500，范围 500–10000。
5. 改完需要重启桥接。`config.json` 的热更新目前只跟上定时任务，不跟上这条地址。

你的助手需要实现下面任一约定（可以两个都做）：

- **即时**：接受 `POST endpoint`，JSON 为 `{ "text": string, "mode": "agent"|"chat", "uploads": [] }`，2xx 即视为已接收。`text` 形如：

  ```text
  [来自 QQ bot（机器人昵称）的留言]
  ……正文……

  [回发目标] group:<群号>
  ```

  私聊则是 `private:<院长QQ>`。正文里如果出现伪造的 `[回发目标]` 行，会被换成占位；**以最后一行桥接追加的为准**。
- **离线**：读取 `memory/bridge/to-guga.jsonl`，每行 `{ "t", "from", "via", "text" }`。`from` 是院长 QQ，`via` 是 `group:<群号>` 或 `private:<QQ>`。即时 POST 成功时不写这一行；服务没开、超时、非 2xx、或还没 configure yourself 时才写。

### 桥接怎么绑定身份

和 `voice_send`、`mode_manage` 同一条本机回环通道、同一枚每轮临时 token（`QQ_BRIDGE_TOKEN`、`QQ_MODE_TOKEN` 与 `QQ_VOICE_TOKEN` 相同）。`tell_guga` 只提交 `{ "text" }` 到 `http://127.0.0.1:<随机端口>/tell-guga`。

- 提问者 QQ 来自这一轮 OneBot 事件，**不是**模型参数。模型不能自报 `asker_qq` 把自己说成院长。
- 回发目标也由桥接按当前会话填写：群聊 `group:<当前群号>`，私聊 `private:<当前用户QQ>`。模型填的目标会被丢掉。
- 只有 `bot.owner` 能转达。其他人调用时直接拒绝，不 POST、不写信箱。
- 没有这枚凭据的进程（包括定时任务）不能转达。

`mode_manage` 把 `{ "op": "status"|"on"|"off" }` 提交到同端口的 `/mode-manage`。私聊可以再带 `group_id`；群聊的目标群以这轮会话为准，模型另报的群号不会生效。只有 `bot.owner` 能改 `modes.json`。不是院长时不写文件。

### 助手怎么把结果发回 QQ

助手追加 `memory/bridge/to-qq.jsonl`，桥接每 3 秒轮询并用 OneBot 发出：

```json
{"type":"group","id":"<群号>","text":"简洁答复"}
```

私聊把 `type` 写成 `private`，`id` 写成 QQ 号。请按上面 `[回发目标]` 填，不要另选会话。回给群的内容会被收成纯文本。

```bash
npm run selftest:tell  # 假个人助手 + 假 OneBot；不连接真实 QQ，不访问公网
```

## 第一次使用

示例配置**不能直接跑**。QQ 号、OneBot token、模型 key、语音 key、教务密码、NapCat 路径、个人助手地址都是占位，要 **configure yourself**。不要把真实密钥或私钥提交进仓库。

- **平台**：Windows。启动脚本是 `.bat`/`.vbs`，其他系统需自行改写。
- **先准备好这些**（都要自己装/下，不在仓库里）：
  - Node ≥ 22.19：https://nodejs.org/ （或 `winget install OpenJS.NodeJS.LTS`）
  - pi：`npm i -g @earendil-works/pi-coding-agent`
  - NapCatQQ：https://github.com/NapNeko/NapCatQQ ，到 Releases 页下 `NapCat.Shell.Windows.Node.zip`（下打包好的 Shell 版，不是 clone 源码），解压即用
  - pdftotext（读 PDF 用，可选）：随 Git for Windows 安装，https://git-scm.com/download/win （或 `winget install Git.Git`）
- **把仓库里的 example 复制成正式文件，再 configure yourself**（示例里的值不能当正式配置）：
  - `config.example.json` → `config.json`（QQ 号、OneBot token、各模型 API key、语音 key、教务账号、`bridge.personalAgent`）
  - `start-napcat.example.bat` → `start-napcat.bat`（填 `NAPCAT_DIR` 和机器人 QQ 号；示例里这两项是空的）
  - `sandbox/.pi/SYSTEM.example.md` → `sandbox/.pi/SYSTEM.md`（机器人人设，按需改）
  - `pi-bot-start-bridge.example.vbs` → `pi-bot-start-bridge.vbs`（路径已自动推导，一般直接复制即可）
- 这些正式文件都已被 `.gitignore` 忽略，不会误提交。
- **想自己加功能**：每个功能一个扩展文件，放在 `sandbox/.pi/extensions/`，照现有文件改即可；桥接侧的钩子在 `src/main.ts`。

## 启动（日常使用）

开机后按顺序双击两个脚本。启动窗口显示进度，**成功后自动关闭，服务转入后台运行**，桌面不留常驻窗口：

1. **先启动 NapCat**：双击 `start-napcat.bat`（含机器人 QQ 号，已被 .gitignore 忽略；首次使用从 `start-napcat.example.bat` 复制并填入自己的值）
   - 自动用机器人号快速登录；登录态失效时会回退二维码，脚本会自动弹出二维码图片，用手机 QQ 扫码即可。
   - 若提示「已在运行」属正常防重复保护；bot 无反应时先双击 `clean-bot.bat` 清理残留进程再重新启动。
   - 若电脑上的官方 QQ 正登录着机器人号，会登录失败——先退出官方 QQ 再启动（手机 QQ 不受影响）。
2. **再启动桥接服务**：双击 `start-bot.bat`（会自动清掉旧桥接进程，防止消息重复回复）

两个窗口都自动关闭 = 启动完成（WebUI 能开、bot 会回消息）。运行日志在 `log-napcat.txt` / `log-bot.txt`（每次启动重写）。

停止/排障：双击 `clean-bot.bat` 一键结束所有相关进程，或直接关机（下次开机重新双击两个脚本即可）。

> 注意：`.bat` 脚本必须保持 **ANSI/GBK 编码**（中文 Windows 的 cmd 要求），且每行注释/echo 的行尾保留一个 ASCII 字符（如英文句点）——否则会出现乱码命令与闪退。

### WebUI 面板

- 地址：http://127.0.0.1:6099/webui
- 密钥（token）在 `<NapCat目录>\napcat\config\webui.json` 的 `token` 字段（首次启动自动生成），登录时填入即可。密钥用于防止本机其他程序访问面板，请勿泄露。

### 人设提示词

机器人的身份设定在 `sandbox/.pi/SYSTEM.md`，改动后下一条消息自动生效。仓库里放的是脱敏模板 `sandbox/.pi/SYSTEM.example.md`，首次使用时复制成 `SYSTEM.md` 再按需修改（`SYSTEM.md` 已被 `.gitignore` 忽略，不会进仓库）。

## 配置

- 首次使用：把 `config.example.json` 复制为 `config.json`，再 **configure yourself**（QQ 号、token、API key、教务账号、个人助手地址）。**`config.json` 已被 .gitignore 忽略，不会进仓库。** 示例文件里的占位符不是可用密钥。
- 主要字段：
  - `onebot.wsUrl` / `onebot.token`：连 NapCat 的 WebSocket 地址与密钥（与 NapCat 的 `onebot11_<QQ号>.json` 中 `websocketServers[0]` 一致）。`onebot.token` 会进入输出脱敏清单。
  - `bot.owner`：最高权限者 QQ 号；`bot.whitelist`：私聊白名单
  - `pi.models`：可用模型别名（如 `{"deepseek-flash": "deepseek-flash", "glm": "aliyun-maas/glm-5.3"}`）
  - `pi.tavilyKey`：Tavily 搜索 key；`pi.aliyunKey` / `pi.aliyunBaseUrl`：百炼实例（用 GLM 时需要，**configure yourself**）。脱敏时的百炼域名从 `aliyunBaseUrl` 解析，不写死某个实例。
  - `entertainment.tts.apiKey`：语音合成密钥，只放本机 `config.json`。它和 `onebot.token` 一样会从任何回复里抹掉。
  - `bridge.personalAgent`：你自己的个人助手。见上文「与本机个人助手的通信桥」。`enabled` 默认应为 false，直到你填好回环地址。
  - `jw`：教务系统账号/密码/学年学期/班级/节次时间（课表功能用）
  - `antispam` / `memory`：反刷屏与旧会话窗口参数
  - `files`：附件处理参数（`maxTextChars` 单文件文本上限、`maxTotalChars` 单条消息总量、`pdftotext` 可执行文件路径）
  - `web`：联网工具参数（`maxTextChars` 单页正文上限，默认 50000，超出截断并标注全文字数）
- NapCat OneBot 网络：`<NapCat目录>\napcat\config\onebot11_<QQ号>.json`（启用正向 WS，端口与 config 一致，改后热重载）。
- 两端 token 必须一致：`config.json` 的 `onebot.token` 与 OneBot 配置里 `websocketServers[0].token` 相同。

## 依赖与环境

- **Node ≥ 22.19**（用到原生 TS 运行与 `--experimental` 特性）。
- **pi**：`npm i -g @earendil-works/pi-coding-agent`。Windows 上若 Git 不在默认路径，需在 `~/.pi/agent/settings.json` 里设 `shellPath` 指向 `bash.exe`。
- **pdftotext**（读 PDF 用）：Git for Windows 自带（`<Git安装目录>/mingw64/bin/pdftotext.exe`），桥接会从 PATH 与 Git 安装目录自动查找；找不到时 PDF 会如实回复读不了，可在 `config.json` 的 `files.pdftotext` 指定完整路径。Word/Excel/PPT 不需要外部工具。
- **NapCatQQ**（https://github.com/NapNeko/NapCatQQ）：到 Releases 页下 `NapCat.Shell.Windows.Node.zip`，解压即用；若启动报 `wrapper.node` 加载失败，从 QQ 安装包的 `Files/versions/*/resources/app/` 提取 `crypto.dll`、`ssl.dll`、`dbghelp.dll` 放入 NapCat 目录。
- **课表的加密脚本**：`schedule/vendor/` 下的 jsbn/rsa 等文件来自教务系统页面（不随仓库分发）。首次使用课表功能前，从教务系统登录页引用的路径下载：
  `http://<教务系统域名>/zftal-ui-v5-1.0.2/assets/plugins/crypto/rsa/{jsbn,prng4,rng,rsa,base64}.js`

### 网络访问范围

机器人**不访问外网**：`web_read` 直连国内站点，境外站点（YouTube、X、OpenAI 等）读不到，会如实说明并改用搜索找替代信息。搜索（Tavily）走直连。所有输出经统一脱敏（密钥不外泄）。精确替换清单包括 `onebot.token`、`pi.tavilyKey`、`pi.aliyunKey`、`entertainment.tts.apiKey`、`jw.password`，以及从 `pi.aliyunBaseUrl` 解析出的百炼主机名和该 URL 本身。短于 8 个字符的值不会做整段替换，以免误伤普通句子。

### 文档取文回归

`src/docparse.ts`（PDF/Word/Excel/PPT 取文）可以脱离 bot 进程直接验证，改动后建议拿几个真实文件跑一遍：

```bash
node scripts/docparse-selftest.ts [-v] 文件1 文件2 ...
```

输出每个文件是否读成文本、字符数、转换说明与耗时；`-v` 会打印正文预览，用来检查表格是否对得齐、日期是否还原、PDF 分页标记是否正常。

### 注意

- 机器人号与官方桌面 QQ **互斥**：同一账号同一时间只能一个桌面端在线，用机器人前需退出官方 QQ（手机端不受影响）。
- 第三方协议客户端（NapCat）可能触发腾讯风控（强制下线 / 要求身份验证），建议用独立小号做机器人。
