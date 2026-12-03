import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { WebSocketServer, type WebSocket } from "ws";

/**
 * 娱乐模式「有时只发图」端到端冒烟（临时副本 + 假 OneBot + 假 pi，不连接真实 QQ）：
 * 覆盖情绪反应的纯图概率、文字回答保留、点名时模型只选图的补答，以及图片发送回退。
 * 用法：node scripts/stickers-only-smoke-selftest.ts
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const temp = mkdtempSync(path.join(root, ".stickers-only-smoke-"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const HAPPY = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
await new Promise<void>((resolve) => server.once("listening", resolve));
const address = server.address();
assert.ok(address && typeof address === "object");

const sent: any[] = [];
const rejectImageGroups = new Set<string>();
let counter = 0;
let socket: WebSocket | undefined;
server.on("connection", (ws) => {
  socket = ws;
  ws.on("message", (raw) => {
    const req = JSON.parse(String(raw));
    let data: any = {};
    let ok = true;
    if (req.action === "get_group_list") data = [];
    else if (req.action === "get_group_member_list") data = [];
    else if (req.action === "get_group_info") data = { group_name: "合成测试群" };
    else if (req.action === "send_msg") {
      sent.push(req);
      const gid = String(req.params.group_id);
      const hasImage = Array.isArray(req.params.message) && req.params.message.some((s: any) => s?.type === "image");
      // 模拟明确的 API 拒绝：只拒含图消息，纯文字照常成功
      if (rejectImageGroups.has(gid) && hasImage) ok = false;
      else data = { message_id: ++counter };
    }
    ws.send(JSON.stringify(ok ? { status: "ok", retcode: 0, data, echo: req.echo } : { status: "failed", retcode: 100, data: null, echo: req.echo }));
  });
});

const owner = "12345";
const bot = "34567";
const callsPath = path.join(temp, "calls.jsonl");
const configPath = path.join(temp, "config.json");
let child: ReturnType<typeof spawn> | undefined;
let output = "";

function ymd(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}
function emit(gid: string, text: string, addressed = false): void {
  socket!.send(
    JSON.stringify({
      post_type: "message",
      message_type: "group",
      group_id: gid,
      user_id: owner,
      message_id: ++counter,
      time: Math.floor(Date.now() / 1000),
      sender: { nickname: "合成用户", role: "member" },
      message: [...(addressed ? [{ type: "at", data: { qq: bot } }] : []), { type: "text", data: { text } }],
    }),
  );
}
function sentTo(gid: string): any[] {
  return sent.filter((r) => String(r.params.group_id) === gid);
}
function msgsTo(gid: string): any[][] {
  return sentTo(gid).map((r) => r.params.message as any[]);
}
function waitFor(test: () => boolean, label: string, ms = 20000): Promise<void> {
  return (async () => {
    const end = Date.now() + ms;
    while (!test()) {
      if (child && child.exitCode !== null) throw new Error(`桥接提前退出（${child.exitCode}）：${output.slice(-2000)}`);
      if (Date.now() > end) throw new Error(`${label} 超时：${output.slice(-2000)}`);
      await sleep(25);
    }
  })();
}
async function startBot(probability: number): Promise<void> {
  socket = undefined;
  output = "";
  writeFileSync(
    configPath,
    JSON.stringify({
      onebot: { wsUrl: `ws://127.0.0.1:${address.port}`, token: "synthetic" },
      bot: { selfId: bot, nickname: "合成机器人", atAliases: ["合成机器人"], owner, whitelist: [owner], maxConcurrent: 2, timeoutMs: 15000, defaultGroup: "g1" },
      pi: { command: process.execPath, args: [path.join(here, "fixtures", "stickers-smoke-pi.mjs")], thinking: "" },
      antispam: { enabled: false },
      memory: {},
      entertainment: { replyFrequency: 1, media: { stickerOnlyProbability: probability } },
    }),
  );
  child = spawn(process.execPath, [path.join(temp, "src", "main.ts")], {
    cwd: temp,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, SMOKE_CALLS: callsPath },
  });
  child.stdout!.on("data", (d: Buffer) => (output += d.toString("utf8")));
  child.stderr!.on("data", (d: Buffer) => (output += d.toString("utf8")));
  await waitFor(() => !!socket && socket.readyState === 1, "桥接连接假 OneBot");
}
async function stopBot(): Promise<void> {
  if (child && child.exitCode === null && child.signalCode === null) {
    const closed = new Promise((resolve) => child!.once("close", resolve));
    child.kill("SIGTERM");
    await closed;
  }
  child = undefined;
  socket = undefined;
}
function botChatLines(gid: string): string[] {
  const file = path.join(temp, "memory", "group-chat", `${gid}-${ymd()}.jsonl`);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((e) => e.u === bot)
    .map((e) => String(e.m ?? ""));
}

try {
  // ── 临时项目：src 副本 + zf.ts + 素材 + 娱乐模式群 ──
  cpSync(path.join(root, "src"), path.join(temp, "src"), { recursive: true });
  mkdirSync(path.join(temp, "schedule"), { recursive: true });
  cpSync(path.join(root, "schedule", "zf.ts"), path.join(temp, "schedule", "zf.ts"));
  mkdirSync(path.join(temp, "sandbox"), { recursive: true });
  mkdirSync(path.join(temp, "stickers"), { recursive: true });
  writeFileSync(path.join(temp, "stickers", "happy.png"), HAPPY);
  writeFileSync(path.join(temp, "stickers", "bubble.gif"), Buffer.from("4749463839", "hex"));
  // 清单里登记但启动前删掉：运行时应把它过滤掉，绝不能进入纯图分支
  writeFileSync(path.join(temp, "stickers", "gone.png"), HAPPY);
  writeFileSync(
    path.join(temp, "stickers", "manifest.json"),
    JSON.stringify({
      version: 1,
      stickers: [
        { id: "happy", file: "happy.png", name: "开心", description: "一起开心" },
        { id: "bubble", file: "bubble.gif", name: "冒泡", description: "轻松冒泡" },
        { id: "gone", file: "gone.png", name: "已删除", description: "图片不可用" },
      ],
    }),
  );
  unlinkSync(path.join(temp, "stickers", "gone.png"));
  writeFileSync(path.join(temp, "modes.json"), JSON.stringify({ entertainment: { groups: ["g1", "g2", "g3", "g4", "g5", "g6", "g7", "g8", "g9"] } }));

  // ══ 概率 1：简短情绪反应可只发图 ══
  await startBot(1);

  emit("g1", "SMOKE_LAUGH");
  await waitFor(() => sentTo("g1").length > 0, "g1 只发图");
  assert.equal(sentTo("g1").length, 1);
  const onlyImage = msgsTo("g1")[0];
  assert.deepEqual(onlyImage.map((s) => s.type), ["image"]);
  assert.equal(onlyImage[0].data.file, "base64://" + HAPPY.toString("base64"));
  await waitFor(() => output.includes("[ent] 主动插话 -> 群 g1: [表情包]"), "g1 纯图日志");
  await waitFor(() => botChatLines("g1").join("\n").includes("[表情包]"), "g1 记账为表情包");
  assert.deepEqual(botChatLines("g1"), ["[表情包]"]);
  console.log("PASS 概率 1：文字+图只发图片段、不带文字；日志与群聊历史只记 [表情包]");

  // ── 纯图发送被 API 拒绝：用刚丢弃的文字回退发送 ──
  rejectImageGroups.add("g2");
  emit("g2", "SMOKE_LAUGH");
  await waitFor(() => msgsTo("g2").length >= 2, "g2 纯图被拒后回退文字");
  const [rejectedTry, fallbackTry] = msgsTo("g2");
  assert.deepEqual(rejectedTry.map((s) => s.type), ["image"], "第一次只发图");
  assert.deepEqual(fallbackTry.map((s) => s.type), ["text"], "回退只发文字");
  assert.equal(fallbackTry[0].data.text, "哈哈哈");
  await waitFor(() => output.includes("[ent] 纯图发送失败，回退文字 -> 群 g2"), "g2 回退日志");
  await waitFor(() => botChatLines("g2").join("\n").includes("哈哈哈"), "g2 回退记账");
  assert.deepEqual(botChatLines("g2"), ["哈哈哈"]);
  console.log("PASS 纯图失败：图片被拒后用刚丢弃的文字回退发送，文字不丢、记账按文字");

  // ── 图片不可用：不进入纯图分支，老老实实发文字 ──
  emit("g3", "SMOKE_GONE");
  await waitFor(() => msgsTo("g3").length > 0, "g3 图片不可用");
  assert.equal(msgsTo("g3").length, 1);
  assert.deepEqual(msgsTo("g3")[0].map((s) => s.type), ["text"]);
  assert.equal(msgsTo("g3")[0][0].data.text, "还是说话");
  await waitFor(() => botChatLines("g3").join("\n").includes("还是说话"), "g3 文字记账");
  assert.deepEqual(botChatLines("g3"), ["还是说话"]);
  console.log("PASS 图片不可用：清单校验过滤缺文件，不进入纯图分支，照常发文字");

  emit("g4", "大家说这个方案怎么样 SMOKE_PURE_IMAGE");
  await waitFor(() => output.includes("[ent] 放弃插话 -> 群 g4"), "g4 主动讨论缺少文字");
  assert.equal(msgsTo("g4").length, 0);
  assert.deepEqual(botChatLines("g4"), []);
  console.log("PASS 概率 1：主动接话如果只选了图，没有文字，保持安静");

  emit("g7", "介绍一下自己 SMOKE_INTRO", true);
  await waitFor(() => msgsTo("g7").length > 0, "g7 点名介绍自己");
  assert.deepEqual(msgsTo("g7")[0].map((s) => s.type), ["text", "image"]);
  assert.equal(msgsTo("g7")[0][0].data.text, "我是香企鹅，平时帮大家查课表。");
  console.log("PASS 概率 1：点名要求自我介绍时，保留完整回答和配图");

  emit("g8", "大家说这个方案怎么样 SMOKE_DISCUSS");
  await waitFor(() => msgsTo("g8").length > 0, "g8 主动接话讨论");
  assert.deepEqual(msgsTo("g8")[0].map((s) => s.type), ["text", "image"]);
  assert.equal(msgsTo("g8")[0][0].data.text, "我觉得可以先做个小范围测试。");
  console.log("PASS 概率 1：主动参与讨论时也保留看法和配图");

  emit("g9", "介绍一下自己 SMOKE_PURE_IMAGE", true);
  await waitFor(() => msgsTo("g9").length > 0, "g9 纯图改为文字补答");
  assert.equal(msgsTo("g9").length, 1);
  assert.deepEqual(msgsTo("g9")[0].map((s) => s.type), ["text"]);
  assert.equal(msgsTo("g9")[0][0].data.text, "我是香企鹅，平时在群里帮忙答疑和查课表。");
  console.log("PASS 点名回复若只选了图，会补生成一条文字回答");

  await stopBot();

  // ══ 概率 0：文字+图保持原样 ══
  await startBot(0);

  emit("g5", "SMOKE_LAUGH");
  await waitFor(() => msgsTo("g5").length > 0, "g5 图文");
  assert.equal(msgsTo("g5").length, 1);
  assert.deepEqual(msgsTo("g5")[0].map((s) => s.type), ["text", "image"]);
  assert.equal(msgsTo("g5")[0][0].data.text, "哈哈哈");
  await waitFor(() => botChatLines("g5").join("\n").includes("哈哈哈 [表情包]"), "g5 图文记账");
  assert.deepEqual(botChatLines("g5"), ["哈哈哈 [表情包]"]);
  console.log("PASS 概率 0：文字+图按原样一起发送，记账保持「文字 [表情包]」");

  emit("g6", "SMOKE_PURE_IMAGE");
  await waitFor(() => output.includes("[ent] 放弃插话 -> 群 g6"), "g6 主动插话缺少文字");
  assert.equal(msgsTo("g6").length, 0);
  console.log("PASS 概率 0：模型只选图也不能绕过纯图概率");

  console.log("stickers-only-smoke-selftest: all passed（临时副本 + 假 OneBot + 假 pi，未连接 QQ）");
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    const closed = new Promise((resolve) => child!.once("close", resolve));
    child.kill("SIGTERM");
    await closed;
  }
  for (const ws of server.clients) ws.terminate();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(temp, { recursive: true, force: true });
}
