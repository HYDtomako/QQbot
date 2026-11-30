import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { WebSocketServer, type WebSocket } from "ws";
import { ModeTurns } from "../src/mode-turns.ts";
import { chatDate, parseChatLog } from "../src/group-chat.ts";

const flags = new Map<string, boolean>([["a", true]]);
const turns = new ModeTurns(g => flags.get(g) ?? false);
const a = turns.begin("a"), b = turns.begin("b"), privateTurn = turns.begin();
flags.set("a", false); turns.invalidate("a"); flags.set("a", true); turns.invalidate("a");
assert.equal(a.isCurrent(), false);
assert.equal(a.signal.aborted, true);
assert.equal(b.isCurrent(), true);
assert.equal(privateTurn.isCurrent(), true);
const nextA = turns.begin("a"); a.finish();
assert.equal(nextA.isCurrent(), true);
turns.close();
assert.equal(nextA.signal.aborted, true);
assert.equal(b.signal.aborted, true);
assert.equal(turns.begin("a").isCurrent(), false);
console.log("PASS mode guard: snapshot、ABA、分组取消、私聊隔离、释放和关闭");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const temp = mkdtempSync(path.join(root, ".mode-switch-"));
const owner = "12345", bot = "34567", group = "45678", otherGroup = "45679", proGroup = "45680", summaryGroup = "45681", rejectGroup = "45682";
const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
await new Promise<void>(resolve => server.once("listening", resolve));
const address = server.address();
assert.ok(address && typeof address !== "string");
let socket: WebSocket | undefined, child: ReturnType<typeof spawn> | undefined;
let counter = 0, output = "";
const sent: any[] = [];
let slowQuote: { echo: string; ws: WebSocket } | undefined;
let imageRejection: { echo: string; ws: WebSocket } | undefined;
server.on("connection", ws => {
  socket = ws;
  ws.on("message", raw => {
    const request = JSON.parse(String(raw));
    if (request.action === "get_msg" && request.params.message_id === "slow-quote") {
      slowQuote = { echo: request.echo, ws }; return;
    }
    let data: any = {};
    if (request.action === "get_group_list" || request.action === "get_group_member_list") data = [];
    if (request.action === "get_group_info") data = { group_name: "模式切换测试群" };
    if (request.action.startsWith("send_")) {
      sent.push(request);
      if (request.action === "send_msg" && String(request.params.group_id) === rejectGroup
        && request.params.message.some((s: any) => s.type === "image")) {
        imageRejection = { echo: request.echo, ws }; return;
      }
      data = { message_id: ++counter, forward_id: `fixture-${counter}` };
    }
    ws.send(JSON.stringify({ status: "ok", retcode: 0, echo: request.echo, data }));
  });
});
const memory = path.join(temp, "memory");
const callsPath = path.join(temp, "sandbox", "mode-calls.jsonl");
const calls = (): any[] => existsSync(callsPath) ? readFileSync(callsPath, "utf8").trim().split("\n").filter(Boolean).map(x => JSON.parse(x)) : [];
function textOf(request: any): string {
  return JSON.stringify(request.params);
}
function wasSent(text: string): boolean { return sent.some(s => textOf(s).includes(text)); }
async function waitFor(check: () => boolean, label: string) {
  const deadline = Date.now() + 15000;
  while (!check()) {
    if (child && child.exitCode !== null) throw new Error(`bridge exited: ${output.slice(-2000)}`);
    if (Date.now() > deadline) throw new Error(`${label} timed out: ${output.slice(-2500)}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}
function emit(text: string, gid = group, at = true, extra: any[] = []) {
  socket!.send(JSON.stringify({ post_type: "message", message_type: "group", user_id: owner, group_id: gid,
    message_id: ++counter, time: Math.floor(Date.now() / 1000), sender: { nickname: "合成用户", role: "member" },
    message: [...(at ? [{ type: "at", data: { qq: bot } }] : []), { type: "text", data: { text } }, ...extra],
  }));
}
async function toggle(on: boolean, gid = group) {
  const before = sent.length;
  emit(`${on ? "开启" : "关闭"}娱乐模式`, gid);
  const text = `娱乐模式已${on ? "开启" : "关闭"}：群 ${gid}。`;
  await waitFor(() => sent.slice(before).some(s => textOf(s).includes(text)), "mode acknowledgement");
  const acknowledgement = sent.slice(before).find(s => textOf(s).includes(text));
  assert.equal(acknowledgement.action, "send_msg");
  assert.deepEqual(acknowledgement.params.message, [{ type: "text", data: { text } }]);
  const saved = JSON.parse(readFileSync(path.join(temp, "modes.json"), "utf8"));
  assert.equal(saved.entertainment.groups.includes(gid), on);
}
async function ask(key: string, gid = group, prefix = "") {
  emit(prefix + key, gid);
  await waitFor(() => calls().some(c => c.key === key), key + " started");
  await waitFor(() => wasSent(`answer:${key}`), key + " sent");
  return calls().find(c => c.key === key);
}
function release(key: string) { writeFileSync(path.join(temp, "sandbox", `release-${key}`), "ok"); }
const groupSession = (gid: string) => path.join(memory, `group-shared-${gid}.jsonl`);
try {
  cpSync(path.join(root, "src"), path.join(temp, "src"), { recursive: true });
  mkdirSync(path.join(temp, "schedule")); cpSync(path.join(root, "schedule", "zf.ts"), path.join(temp, "schedule", "zf.ts"));
  mkdirSync(path.join(temp, "sandbox")); mkdirSync(path.join(temp, "stickers")); mkdirSync(path.join(memory, "group-chat"), { recursive: true });
  const old = "LEGACY_MIXED_PROTOCOL " + '{"text":"旧娱乐会话","sticker":null}\n'.repeat(60);
  const oldSessions = ["group", "ent-group", "mode-v2-normal-group", "mode-v2-ent-group"]
    .map(prefix => path.join(memory, `${prefix}-${group}.jsonl`));
  for (const file of oldSessions) writeFileSync(file, old);
  const stamp = new Date().toISOString();
  writeFileSync(path.join(memory, "group-chat", `${group}-${chatDate()}.jsonl`), [
    { t: stamp, u: owner, n: "甲", m: "正常历史证据", entertainment: false },
    { t: stamp, u: owner, n: "甲", m: "娱乐历史证据", entertainment: true },
    { t: stamp, u: owner, n: "甲", m: "旧未标记历史证据" },
    { t: stamp, u: bot, n: "机器人", m: JSON.stringify({ text: "历史正文", sticker: "old_secret" }), entertainment: false },
    { t: stamp, u: owner, n: "甲", m: "[图片1]", id: "image-history", entertainment: true },
    { kind: "media", id: "image-history", descriptions: ["娱乐模式识别的图片"] },
    { t: stamp, u: owner, n: "甲", m: "已撤回的群消息", id: "recalled-history", entertainment: true },
    { kind: "recall", id: "recalled-history" },
  ].map(x => JSON.stringify(x)).join("\n") + "\n");
  writeFileSync(path.join(memory, "group-chat", `${proGroup}-${chatDate()}.jsonl`),
    JSON.stringify({ t: stamp, u: owner, n: "甲", m: "主动插话能看到普通模式的话题", entertainment: false }) + "\n");
  writeFileSync(path.join(temp, "stickers", "happy.png"), Buffer.from("89504e470d0a1a0a", "hex"));
  writeFileSync(path.join(temp, "stickers", "manifest.json"), JSON.stringify({ version: 1, stickers: [{ id: "happy", file: "happy.png", name: "开心", description: "合成素材" }] }));
  writeFileSync(path.join(temp, "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(path.join(temp, "modes.json"), JSON.stringify({ entertainment: { groups: [proGroup, rejectGroup] } }));
  writeFileSync(path.join(temp, "config.json"), JSON.stringify({
    onebot: { wsUrl: `ws://127.0.0.1:${address.port}`, token: "synthetic" },
    bot: { selfId: bot, nickname: "合成机器人", owner, whitelist: [owner], atAliases: ["合成机器人"], maxConcurrent: 3, timeoutMs: 12000 },
    pi: { command: process.execPath, args: [path.join(root, "scripts", "fixtures", "pi-modes-fixture.mjs")], thinking: "", models: { test: "synthetic" }, defaultModel: "test" },
    antispam: { enabled: false }, entertainment: { replyFrequency: 1, media: { stickerOnlyProbability: 0 } },
  }));
  child = spawn(process.execPath, [path.join(temp, "src", "main.ts")], { cwd: temp, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout!.on("data", chunk => { output += String(chunk); }); child.stderr!.on("data", chunk => { output += String(chunk); });
  await waitFor(() => !!socket, "connect");

  let trace = await ask("CASE_NORMAL");
  for (const text of ["正常历史证据", "娱乐历史证据", "旧未标记历史证据", "历史正文", "娱乐模式识别的图片"]) {
    assert.ok(trace.prompt.includes(text), text);
  }
  assert.doesNotMatch(trace.prompt, /已撤回的群消息|old_secret|LEGACY_MIXED_PROTOCOL|\[回复协议\]/);
  assert.equal(path.basename(trace.session), path.basename(groupSession(group)));
  assert.equal(trace.previous, "");
  const sharedSession = trace.session;
  await toggle(true);
  trace = await ask("CASE_ENT_IMAGE");
  assert.match(trace.prompt, /正常历史证据/);
  assert.match(trace.prompt, /娱乐历史证据/);
  assert.match(trace.prompt, /\[回复协议\]/);
  assert.equal(trace.session, sharedSession);
  assert.match(trace.previous, /answer:CASE_NORMAL/);
  assert.equal(wasSent("旧普通模式额外回复"), false);
  for (const file of oldSessions) assert.equal(readFileSync(file, "utf8"), old);
  assert.ok(sent.some(s => textOf(s).includes("answer:CASE_ENT_IMAGE") && textOf(s).includes("base64://")));
  console.log("PASS main: 两种模式共享近期发言，普通切到娱乐时续接会话并正常发图");

  emit("CASE_ENT_HOLD"); await waitFor(() => calls().some(c => c.key === "CASE_ENT_HOLD"), "ent pending");
  emit("CASE_ENT_QUEUED");
  const otherTrace = await ask("CASE_OTHER_UNAFFECTED", otherGroup);
  assert.doesNotMatch(otherTrace.prompt, /正常历史证据|娱乐历史证据|CASE_ENT_IMAGE/);
  assert.equal(otherTrace.previous, "");
  assert.notEqual(otherTrace.session, sharedSession);
  await toggle(false); release("CASE_ENT_HOLD");
  trace = await ask("CASE_AFTER_ENT_CANCEL");
  assert.equal(trace.session, sharedSession);
  assert.match(trace.previous, /answer:CASE_NORMAL/);
  assert.match(trace.previous, /answer:CASE_ENT_IMAGE/);
  assert.doesNotMatch(trace.previous, /CASE_ENT_HOLD|CASE_ENT_QUEUED/);
  assert.doesNotMatch(trace.prompt, /\[回复协议\]/);
  assert.equal(sent.filter(s => textOf(s).includes("base64://")).length, 1);
  assert.equal(wasSent("answer:CASE_ENT_HOLD"), false);
  assert.equal(wasSent("answer:CASE_ENT_QUEUED"), false);
  assert.equal(calls().some(c => c.key === "CASE_ENT_QUEUED"), false);
  console.log("PASS main: 关闭模式取消正在生成与群内排队回复，其他群不受影响");

  emit("CASE_NORMAL_HOLD"); await waitFor(() => calls().some(c => c.key === "CASE_NORMAL_HOLD"), "normal pending");
  await toggle(true); await toggle(false); release("CASE_NORMAL_HOLD");
  await ask("CASE_AFTER_ABA");
  assert.equal(wasSent("answer:CASE_NORMAL_HOLD"), false);
  console.log("PASS main: 正常生成中切娱乐、再切回正常，旧任务不会复活");

  emit("CASE_IDEMPOTENT_HOLD"); await waitFor(() => calls().some(c => c.key === "CASE_IDEMPOTENT_HOLD"), "idempotent pending");
  await toggle(false);
  emit("CASE_AFTER_IDEMPOTENT");
  await ask("CASE_OTHER_DURING_IDEMPOTENT", otherGroup);
  assert.equal(calls().some(c => c.key === "CASE_AFTER_IDEMPOTENT"), false);
  release("CASE_IDEMPOTENT_HOLD");
  await waitFor(() => wasSent("answer:CASE_IDEMPOTENT_HOLD"), "same mode keeps turn");
  await waitFor(() => wasSent("answer:CASE_AFTER_IDEMPOTENT"), "queued after same mode command");
  assert.match(calls().find(c => c.key === "CASE_AFTER_IDEMPOTENT").previous, /answer:CASE_IDEMPOTENT_HOLD/);
  console.log("PASS main: 重复设置同一模式时，问答仍按顺序续写同一会话");

  emit("CASE_PROACTIVE_HOLD", proGroup, false);
  await waitFor(() => calls().some(c => c.key === "CASE_PROACTIVE_HOLD"), "proactive pending");
  assert.match(calls().find(c => c.key === "CASE_PROACTIVE_HOLD").prompt, /主动插话能看到普通模式的话题/);
  await toggle(false, proGroup); release("CASE_PROACTIVE_HOLD");
  await ask("CASE_AFTER_PROACTIVE", proGroup);
  assert.equal(wasSent("answer:CASE_PROACTIVE_HOLD"), false);
  console.log("PASS main: 已启动的主动插话在关模式后不发送");

  emit("CASE_STALE_ATTACHMENT", group, true, [{ type: "reply", data: { id: "slow-quote" } }]);
  await waitFor(() => !!slowQuote, "quote pending");
  await toggle(true);
  slowQuote!.ws.send(JSON.stringify({ status: "ok", retcode: 0, echo: slowQuote!.echo, data: { group_id: group, sender: { nickname: "甲" }, message: [{ type: "text", data: { text: "迟到引用" } }] } }));
  await ask("CASE_AFTER_ATTACHMENT");
  assert.equal(calls().some(c => c.key === "CASE_STALE_ATTACHMENT"), false);
  console.log("PASS main: 模式切换后，迟到附件不会用新模式写进旧会话");

  const summaryFile = groupSession(summaryGroup);
  const expired = "HOLD_SUMMARY_FIXTURE".repeat(100);
  writeFileSync(summaryFile, expired);
  const oldTime = new Date(Date.now() - 600000); utimesSync(summaryFile, oldTime, oldTime);
  emit("CASE_CANCEL_SUMMARY", summaryGroup);
  await waitFor(() => calls().some(c => c.key === "CASE_SUMMARY_HOLD"), "summary pending");
  await toggle(true, summaryGroup);
  assert.equal(readFileSync(summaryFile, "utf8"), expired);
  release("CASE_SUMMARY_HOLD");
  trace = await ask("CASE_AFTER_SUMMARY", summaryGroup);
  assert.match(trace.prompt, /合成同模式摘要/);
  assert.equal(trace.entertainment, true);
  assert.equal(trace.previous, "");
  assert.equal(calls().some(c => c.key === "CASE_CANCEL_SUMMARY"), false);
  assert.equal(wasSent("answer:CASE_CANCEL_SUMMARY"), false);
  console.log("PASS main: 切换期间保留旧窗口，下一轮可重新摘要并带入新会话");

  emit("CASE_ENT_FALLBACK", rejectGroup);
  await waitFor(() => !!imageRejection, "image API pending");
  await toggle(false, rejectGroup);
  imageRejection!.ws.send(JSON.stringify({ status: "failed", retcode: 100, echo: imageRejection!.echo, data: {} }));
  await ask("CASE_AFTER_REJECTION", rejectGroup);
  assert.equal(sent.filter(s => textOf(s).includes("answer:CASE_ENT_FALLBACK")).length, 1,
    "API 已提交的图片请求不可撤销，但关闭模式后不能再回退发送旧文字");
  console.log("PASS main: 图片API等待中关模式，拒绝返回后不追加旧模式文字回退");

  await toggle(false);
  const beforeLeak = readFileSync(groupSession(group), "utf8");
  let before = sent.length; emit("CASE_LEAK");
  await waitFor(() => sent.length > before && wasSent("已处理"), "normal JSON guard");
  assert.doesNotMatch(textOf(sent.at(-1)), /sticker|base64:\/\//);
  assert.equal(readFileSync(groupSession(group), "utf8"), beforeLeak);
  trace = await ask("CASE_AFTER_LEAK"); assert.equal(trace.previous, beforeLeak);
  before = sent.length; emit("CASE_EMPTY"); await waitFor(() => sent.length > before, "empty protocol fallback");
  assert.doesNotMatch(textOf(sent.at(-1)), /sticker/);
  console.log("PASS main: 普通模式内部 JSON 只发正文，空协议给文字兜底，共享会话保留此前历史");

  before = sent.length; emit("请返回 JSON 原文 CASE_LITERAL"); await waitFor(() => sent.length > before, "literal JSON");
  assert.match(textOf(sent.at(-1)), /sticker/);
  assert.match(readFileSync(groupSession(group), "utf8"), /字面示例/);
  before = sent.length; emit("CASE_BUSINESS_JSON"); await waitFor(() => sent.length > before, "business JSON");
  assert.match(textOf(sent.at(-1)), /status/);
  const chat = parseChatLog(readFileSync(path.join(memory, "group-chat", `${group}-${chatDate()}.jsonl`), "utf8"));
  assert.ok(chat.some(e => e.u === bot && e.m === "已处理" && e.entertainment === false));
  assert.doesNotMatch(output, /ReferenceError|TypeError|ERR_MODULE_NOT_FOUND/);
  console.log("PASS main: 用户明确要求的 JSON 和普通业务 JSON 不被误拆，日志保存实际正文");
  console.log("mode-switch-selftest: 11/11 passed（临时项目、假 OneBot、可控模型；未连接真实 QQ）");
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    const done = new Promise(resolve => child!.once("close", resolve)); child.kill("SIGTERM"); await done;
  }
  for (const ws of server.clients) ws.terminate();
  await new Promise<void>(resolve => server.close(() => resolve()));
  rmSync(temp, { recursive: true, force: true });
}
