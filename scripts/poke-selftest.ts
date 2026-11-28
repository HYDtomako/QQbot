/**
 * 被戳一戳自测：纯逻辑（解析/门控/配置夹取/冷温热三档/窗口过期/群冷却优先/首次必回）
 * + 整桥集成（假 OneBot + 合成模型，不连接真实 QQ）。回戳形态细节见
 * scripts/poke-back-selftest.ts。
 *
 * 运行：node scripts/poke-selftest.ts
 */
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { WebSocketServer, type WebSocket } from "ws";
import {
  buildPokePrompt,
  cleanPokeReply,
  parsePokeEvent,
  pokeIntent,
  PokeScheduler,
  resolvePokeSettings,
} from "../src/poke.ts";

const BOT = "1802956138";
const ENT_GROUP = "1126132535";
const ENT_GROUP_2 = "1126132536";
const PLAIN_GROUP = "1126543971";
const USER_A = "10001";
const USER_B = "10002";
const USER_C = "10003";

const pokeNotice = (over: Record<string, unknown> = {}) => ({
  post_type: "notice",
  notice_type: "notify",
  sub_type: "poke",
  user_id: Number(USER_A),
  target_id: Number(BOT),
  group_id: Number(ENT_GROUP),
  sender_id: Number(USER_A),
  time: Math.floor(Date.now() / 1000),
  sender: { nickname: "甲" },
  ...over,
});

// ── 1. 解析：只认「群里戳机器人」 ──
const parsed = parsePokeEvent(pokeNotice(), BOT);
assert.deepEqual(parsed, { groupId: ENT_GROUP, userId: USER_A, nickname: "甲" });
assert.equal(parsePokeEvent(pokeNotice({ target_id: Number(USER_B) }), BOT), null, "互戳不处理");
assert.equal(parsePokeEvent(pokeNotice({ group_id: undefined }), BOT), null, "私聊 poke 不处理");
assert.equal(parsePokeEvent(pokeNotice({ user_id: Number(BOT) }), BOT), null, "自己戳自己不处理");
assert.equal(parsePokeEvent(pokeNotice({ post_type: "message" }), BOT), null);
assert.equal(parsePokeEvent(pokeNotice({ notice_type: "group_recall" }), BOT), null);
assert.equal(parsePokeEvent(pokeNotice({ sub_type: "input_status" }), BOT), null);
assert.equal(parsePokeEvent(pokeNotice({ group_id: "abc" }), BOT), null, "非数字群号不处理");
console.log("PASS parse: 只接受 notice/notify/poke 且 target_id=机器人 的群通知");

// ── 2. 门控：非娱乐模式群、功能关闭都不触发 ──
const isEnt = (gid: string) => gid === ENT_GROUP;
assert.deepEqual(pokeIntent(pokeNotice(), { selfId: BOT, isEntertainment: isEnt }), parsed);
assert.equal(pokeIntent(pokeNotice({ group_id: Number(PLAIN_GROUP) }), { selfId: BOT, isEntertainment: isEnt }), null,
  "非娱乐模式群不触发");
assert.equal(pokeIntent(pokeNotice(), { selfId: BOT, isEntertainment: isEnt, enabled: false }), null,
  "poke.enabled=false 不触发");
assert.equal(pokeIntent(pokeNotice({ target_id: Number(USER_B) }), { selfId: BOT, isEntertainment: isEnt }), null,
  "非戳机器人不触发");
console.log("PASS gate: 非娱乐模式、功能关闭、非戳机器人都返回 null");

// ── 3. 配置默认值与夹取 ──
const defaults = resolvePokeSettings(undefined);
assert.equal(defaults.enabled, true);
assert.equal(defaults.coldProbability, 0.6);
assert.equal(defaults.warmProbability, 0.3);
assert.equal(defaults.pokeBackProbability, 0.5);
assert.equal(defaults.warmAt, 2);
assert.equal(defaults.hotAt, 4);
assert.equal(defaults.windowMs, 600_000);
assert.equal(defaults.silentMs, 1_800_000);
assert.equal(defaults.groupCooldownMs, 60_000);
assert.equal(defaults.timeoutMs, 20_000);
assert.equal(defaults.maxChars, 40);
assert.ok(defaults.fallbackText.length > 0);

assert.equal(resolvePokeSettings({ coldProbability: 2 }).coldProbability, 1, "冷档概率上限夹到 1");
assert.equal(resolvePokeSettings({ coldProbability: -1 }).coldProbability, 0, "冷档概率下限夹到 0");
assert.equal(resolvePokeSettings({ coldProbability: Number.NaN }).coldProbability, 0.6, "NaN 回退默认");
assert.equal(resolvePokeSettings({ warmProbability: 5 }).warmProbability, 1, "温档概率上限夹到 1");
assert.equal(resolvePokeSettings({ warmProbability: -5 }).warmProbability, 0, "温档概率下限夹到 0");
assert.equal(resolvePokeSettings({ warmAt: 0 }).warmAt, 2, "阈值 0 回退默认");
assert.equal(resolvePokeSettings({ warmAt: 2.5 }).warmAt, 2, "小数阈值回退默认");
assert.equal(resolvePokeSettings({ warmAt: 5, hotAt: 7 }).hotAt, 7, "合法阈值保留");
assert.equal(resolvePokeSettings({ warmAt: 5, hotAt: 5 }).warmAt, 2, "hotAt 不大于 warmAt 时回落默认");
assert.equal(resolvePokeSettings({ warmAt: 5, hotAt: 5 }).hotAt, 4);
assert.equal(resolvePokeSettings({ warmAt: 6 }).hotAt, 4, "只配 warmAt 导致阈值颠倒也回落默认");
assert.equal(resolvePokeSettings({ windowMs: 1000 }).windowMs, 1000);
assert.equal(resolvePokeSettings({ windowMs: 0 }).windowMs, 600_000, "窗口 0 回退默认");
assert.equal(resolvePokeSettings({ windowMs: -5 }).windowMs, 600_000);
assert.equal(resolvePokeSettings({ windowMs: 1.5 }).windowMs, 600_000, "窗口必须是整数");
assert.equal(resolvePokeSettings({ silentMs: 60_000 }).silentMs, 60_000);
assert.equal(resolvePokeSettings({ silentMs: 0 }).silentMs, 1_800_000, "安静期 0 回退默认");
assert.equal(resolvePokeSettings({ groupCooldownMs: 0 }).groupCooldownMs, 0, "0 表示关闭群冷却");
assert.equal(resolvePokeSettings({ groupCooldownMs: -5 }).groupCooldownMs, 60_000);
assert.equal(resolvePokeSettings({ enabled: false }).enabled, false);
assert.equal(resolvePokeSettings({ fallbackText: "   " }).fallbackText, defaults.fallbackText);
console.log("PASS config: 默认 0.6/0.3/2/4/10min/30min/60s，越界夹取或回落默认");

// ── 4. 三档降级 + 窗口 + 安静期 + 群冷却优先 ──
const baseCfg = {
  coldProbability: 0.6,
  warmProbability: 0.3,
  warmAt: 2,
  hotAt: 4,
  windowMs: 600_000,
  silentMs: 1_800_000,
  groupCooldownMs: 0,
};
/** 按顺序吐出预设随机数，用尽后一直返回最后一个。 */
function seqRandom(...values: number[]): () => number {
  let i = 0;
  return () => values[Math.min(i++, values.length - 1)];
}

// 冷档首次必回 → 温档按概率 → 温档命中只回戳（allowText=false）→ 热档静默 → 本群安静期（不波及他群）
{
  const s = new PokeScheduler(baseCfg, seqRandom(0.9, 0.1));
  assert.deepEqual(s.decide(ENT_GROUP, USER_A, 0),
    { action: "reply", tier: "cold", first: true, allowText: true }, "冷档首次必回，允许文字");
  assert.deepEqual(s.decide(ENT_GROUP, USER_A, 1_000), { action: "skip", reason: "probability" },
    "第 2 次进入温档，0.9 >= 0.3 不回");
  assert.deepEqual(s.decide(ENT_GROUP, USER_A, 2_000),
    { action: "reply", tier: "warm", first: false, allowText: false },
    "第 3 次温档命中，只回戳");
  assert.deepEqual(s.decide(ENT_GROUP, USER_A, 3_000), { action: "skip", reason: "hot" },
    "第 4 次进入热档并静默");
  assert.deepEqual(s.decide(ENT_GROUP, USER_A, 4_000), { action: "skip", reason: "silent" },
    "安静期内同群不回应");
  assert.deepEqual(s.decide(ENT_GROUP_2, USER_A, 4_000),
    { action: "reply", tier: "cold", first: true, allowText: true },
    "本群安静期不影响 B 群：同一用户在 B 群仍按首次必回正常回应");
  assert.deepEqual(s.decide(ENT_GROUP, USER_A, 3_000 + baseCfg.silentMs),
    { action: "reply", tier: "cold", first: false, allowText: true },
    "安静期结束、窗口清零后回到冷档（首次已用掉）");
}
console.log("PASS scheduler: 冷→温→热三档、温档只回戳、本群安静期不波及他群、结束后回到冷档");

// 首次必回：这次同样计入窗口，所以紧接着的第二次已是温档
{
  const s = new PokeScheduler(baseCfg, () => 0.99);
  assert.deepEqual(s.decide(ENT_GROUP, USER_A, 0),
    { action: "reply", tier: "cold", first: true, allowText: true });
  assert.deepEqual(s.decide(ENT_GROUP, USER_A, 1), { action: "skip", reason: "probability" },
    "首次计入窗口，第二次就是温档而非冷档");
}
console.log("PASS first: 首次必回仍生效，且这次计入窗口");

// 群冷却优先，且冷却期内的跳过不消耗「首次必回」
{
  const s = new PokeScheduler({ ...baseCfg, coldProbability: 1, warmProbability: 1, groupCooldownMs: 60_000 }, () => 0);
  assert.deepEqual(s.decide(ENT_GROUP, USER_A, 0),
    { action: "reply", tier: "cold", first: true, allowText: true }, "A 首次回复并记群冷却");
  assert.deepEqual(s.decide(ENT_GROUP, USER_B, 1_000), { action: "skip", reason: "group-cooldown" },
    "群冷却期内 B 的戳被拦下");
  assert.deepEqual(s.decide(ENT_GROUP, USER_B, 60_000),
    { action: "reply", tier: "cold", first: true, allowText: true },
    "群冷却过后 B 的首次必回仍兑现");
}
console.log("PASS group-cooldown: 群冷却优先于分档，且不吞掉首次必回");

// 窗口过期：计数清零后回到冷档
{
  const s = new PokeScheduler({ ...baseCfg, coldProbability: 1, warmProbability: 1, windowMs: 1_000 }, () => 0);
  assert.equal(s.decide(ENT_GROUP, USER_A, 0).action, "reply", "首次必回");
  assert.deepEqual(s.decide(ENT_GROUP, USER_A, 10),
    { action: "reply", tier: "warm", first: false, allowText: false }, "窗口内第 2 次是温档");
  assert.deepEqual(s.decide(ENT_GROUP, USER_A, 2_000),
    { action: "reply", tier: "cold", first: false, allowText: true },
    "超过窗口后计数清零，回到冷档");
}
console.log("PASS window: 滚动窗口过期后计数清零，回到冷档");

// ── 5. 提示词与输出清洗 ──
const prompt = buildPokePrompt({
  groupName: "戳戳测试群",
  botNickname: "企鹅主任",
  userName: "「甲」",
  recentChat: "[12:00] 甲: 在吗",
});
assert.match(prompt, /戳戳测试群/);
assert.match(prompt, /企鹅主任/);
assert.match(prompt, /「甲」/);
assert.match(prompt, /30 字以内/);
assert.match(prompt, /在吗/);
assert.doesNotMatch(buildPokePrompt({ groupName: "g", botNickname: "b", userName: "u", recentChat: "(暂无记录)" }), /暂无记录/);

assert.equal(cleanPokeReply('{"text":"别戳啦","sticker":null}'), "别戳啦", "兼容内部协议");
assert.equal(cleanPokeReply("第一句\n第二句"), "第一句", "只取第一行");
assert.equal(cleanPokeReply("“戳啥呢”"), "戳啥呢", "去引号");
assert.equal(cleanPokeReply("**干嘛**"), "干嘛", "去 Markdown");
assert.equal(cleanPokeReply("   "), "", "空输出交给兜底");
const long = cleanPokeReply("嘿嘿，别戳我啦，我正在忙呢，等会儿再陪你玩好不好呀", 10);
assert.ok(long.length <= 10, "按 maxChars 截断");
assert.match(long, /^嘿嘿，别戳我啦$/);
console.log("PASS prompt/reply: 提示词要素齐全，输出清洗与截断正确");

// ── 6. 整桥集成：假 OneBot + 合成模型（第二次 poke 调用故意失败）──
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
await new Promise<void>((resolve) => server.once("listening", resolve));
const address = server.address();
assert.ok(address && typeof address !== "string");

let socket: WebSocket | undefined;
let activeChild: ReturnType<typeof spawn> | undefined;
let activeOutput = "";
let sent: any[] = [];
let pokeRequests: any[] = [];
let counter = 0;

server.on("connection", (ws) => {
  socket = ws;
  ws.on("message", (raw) => {
    const request = JSON.parse(String(raw));
    let data: any = {};
    if (request.action === "get_group_list" || request.action === "get_group_member_list") data = [];
    if (request.action === "get_group_info") data = { group_name: "戳戳测试群" };
    if (request.action === "send_poke") {
      pokeRequests.push(request);
    } else if (request.action.startsWith("send_")) {
      sent.push(request);
      data = { message_id: ++counter, forward_id: `fixture-${counter}` };
    }
    ws.send(JSON.stringify({ status: "ok", retcode: 0, echo: request.echo, data }));
  });
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const textOf = (request: any): string => JSON.stringify(request.params);

async function waitFor(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!check()) {
    if (activeChild && activeChild.exitCode !== null) throw new Error(`bridge exited: ${activeOutput.slice(-3000)}`);
    if (Date.now() > deadline) throw new Error(`${label} timed out: ${activeOutput.slice(-3000)}`);
    await sleep(20);
  }
}

interface Bridge {
  dir: string;
  child: ReturnType<typeof spawn>;
  output: () => string;
  calls: () => any[];
}

async function startBridge(pokeOverrides: Record<string, unknown>): Promise<Bridge> {
  const dir = mkdtempSync(path.join(root, ".poke-selftest-"));
  cpSync(path.join(root, "src"), path.join(dir, "src"), { recursive: true });
  mkdirSync(path.join(dir, "schedule"));
  cpSync(path.join(root, "schedule", "zf.ts"), path.join(dir, "schedule", "zf.ts"));
  mkdirSync(path.join(dir, "sandbox"));
  mkdirSync(path.join(dir, "stickers"));
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(path.join(dir, "modes.json"), JSON.stringify({ entertainment: { groups: [ENT_GROUP, ENT_GROUP_2] } }));
  writeFileSync(path.join(dir, "config.json"), JSON.stringify({
    onebot: { wsUrl: `ws://127.0.0.1:${address.port}`, token: "synthetic" },
    bot: {
      selfId: BOT, nickname: "合成企鹅", owner: USER_A, whitelist: [USER_A],
      atAliases: ["合成企鹅"], maxConcurrent: 2, timeoutMs: 15000,
    },
    pi: {
      command: process.execPath,
      args: [path.join(root, "scripts", "fixtures", "pi-poke-fixture.mjs")],
      thinking: "",
      models: { test: "synthetic" },
      defaultModel: "test",
    },
    antispam: { enabled: false },
    entertainment: {
      replyFrequency: 0.6,
      poke: {
        enabled: true,
        coldProbability: 1,
        warmProbability: 0,
        pokeBackProbability: 0,
        warmAt: 2,
        hotAt: 4,
        windowMs: 60_000,
        silentMs: 60_000,
        groupCooldownMs: 0,
        timeoutMs: 5000,
        maxChars: 40,
        fallbackText: "合成兜底：别戳啦",
        ...pokeOverrides,
      },
    },
  }));

  socket = undefined;
  sent = [];
  pokeRequests = [];
  const child = spawn(process.execPath, [path.join(dir, "src", "main.ts")], {
    cwd: dir, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  });
  activeChild = child;
  activeOutput = "";
  child.stdout!.on("data", (chunk) => { activeOutput += String(chunk); });
  child.stderr!.on("data", (chunk) => { activeOutput += String(chunk); });
  await waitFor(() => !!socket && socket.readyState === 1, `connect(${dir})`);
  const callsPath = path.join(dir, "sandbox", "poke-calls.jsonl");
  return {
    dir,
    child,
    output: () => activeOutput,
    calls: () => existsSync(callsPath)
      ? readFileSync(callsPath, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line))
      : [],
  };
}

async function stopBridge(bridge: Bridge): Promise<void> {
  const { child } = bridge;
  if (child.exitCode === null && child.signalCode === null) {
    const done = new Promise((resolve) => child.once("close", resolve));
    child.kill("SIGTERM");
    await done;
  }
  rmSync(bridge.dir, { recursive: true, force: true });
}

function emitPoke(groupId: string, userId = USER_A): void {
  socket!.send(JSON.stringify(pokeNotice({
    user_id: Number(userId),
    target_id: Number(BOT),
    sender_id: Number(userId),
    group_id: Number(groupId),
    sender: { nickname: userId === USER_A ? "甲" : "乙" },
  })));
}

const started: Bridge[] = [];
try {
  // 6.1 冷档文字 → 温档只回戳（忽略 pokeBackProbability=0）→ 热档静默 → 本群安静期（B 群不受影响）→ 本群窗口清零
  {
    const b = await startBridge({ coldProbability: 1, warmProbability: 1, windowMs: 10_000, silentMs: 1_500 });
    started.push(b);

    emitPoke(ENT_GROUP);
    await waitFor(() => sent.some((s) => textOf(s).includes("poke-answer:1")), "cold text reply");
    assert.equal(pokeRequests.length, 0, "冷档未命中回戳时不调用 send_poke");
    assert.equal(b.calls().filter((entry) => entry.poke).length, 1, "冷档文字走了一次模型");
    console.log("PASS main: 冷档按概率回应并走文字");

    emitPoke(ENT_GROUP);
    await waitFor(() => pokeRequests.length === 1, "warm poke back #2");
    await sleep(200);
    assert.equal(sent.length, 1, "温档只回戳，不调用 send_msg");
    assert.equal(b.calls().filter((entry) => entry.poke).length, 1, "温档不调用模型");
    assert.equal(String(pokeRequests[0].params.group_id), ENT_GROUP);
    assert.equal(String(pokeRequests[0].params.user_id), USER_A);

    emitPoke(ENT_GROUP);
    await waitFor(() => pokeRequests.length === 2, "warm poke back #3");
    assert.equal(sent.length, 1, "温档仍不发送文字");
    console.log("PASS main: 温档命中只回戳（pokeBackProbability=0 也忽略），不调用 send_msg/模型");

    emitPoke(ENT_GROUP);
    await waitFor(() => b.output().includes("（hot）"), "hot skip log");
    await sleep(300);
    assert.equal(pokeRequests.length, 2, "热档不调用 send_poke");
    assert.equal(sent.length, 1, "热档不发送文字");

    emitPoke(ENT_GROUP);
    await waitFor(() => b.output().includes("（silent）"), "silent skip log");
    emitPoke(ENT_GROUP_2);
    await waitFor(() => sent.length === 2, "reply in other group during silent");
    assert.equal(pokeRequests.length, 2, "安静期内本群不戳回");
    assert.match(textOf(sent[1]), /合成兜底：别戳啦/, "本群安静期不影响 B 群：B 群按冷档回应");
    console.log("PASS main: 热档与本群安静期完全不回应，同一用户在 B 群仍正常回应");

    await sleep(1_600);
    emitPoke(ENT_GROUP);
    await waitFor(() => sent.some((s) => textOf(s).includes("poke-answer:3")), "reply after silent");
    assert.equal(sent.length, 3, "安静期结束后本群重新计为冷档并回应");
    assert.equal(pokeRequests.length, 2, "回到冷档也未调用 send_poke");
    assert.ok(b.output().includes("模型未返回可用回复"), "B 群那次冷档模型调用失败走本地兜底");
    assert.equal(b.child.exitCode, null, "全程桥接仍然存活");
    assert.doesNotMatch(b.output(), /ReferenceError|TypeError|ERR_MODULE_NOT_FOUND/);
    console.log("PASS main: 本群安静期结束、窗口重新计数后回到冷档，文字路径与兜底正常");
    await stopBridge(b);
    started.pop();
  }

  // 6.2 群冷却优先；冷却期内的跳过不消耗首次必回
  {
    const b = await startBridge({ coldProbability: 1, warmProbability: 0, groupCooldownMs: 1_000, windowMs: 60_000 });
    started.push(b);

    emitPoke(ENT_GROUP, USER_A);
    await waitFor(() => sent.some((s) => textOf(s).includes("poke-answer:1")), "A first reply");

    emitPoke(ENT_GROUP, USER_A);
    emitPoke(ENT_GROUP, USER_B);
    await waitFor(() => b.output().includes("（group-cooldown）"), "group cooldown log");
    await sleep(300);
    assert.equal(sent.length, 1, "群冷却期内不回应任何人");

    await sleep(1_100);
    emitPoke(ENT_GROUP, USER_B);
    await waitFor(() => sent.some((s) => textOf(s).includes("合成兜底：别戳啦")), "B first reply after group cooldown");
    assert.equal(sent.length, 2, "群冷却过后 B 的首次必回仍兑现");
    assert.equal(pokeRequests.length, 0, "全程未走回戳");
    assert.equal(b.child.exitCode, null);
    console.log("PASS main: 群冷却优先于分档，且不吞掉首次必回");
    await stopBridge(b);
    started.pop();
  }

  console.log("poke-selftest: all passed（纯逻辑 + 临时项目 + 假 OneBot + 合成模型；未连接真实 QQ）");
} finally {
  for (const b of started.splice(0)) {
    try {
      await stopBridge(b);
    } catch {
      /* 清理失败不影响结果 */
    }
  }
  for (const ws of server.clients) ws.terminate();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
