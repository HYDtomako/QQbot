/**
 * 被戳一戳·回戳形态自测：
 *   - 纯逻辑：pokeBackProbability / 冷温概率默认值与夹取、掷骰边界、回戳失败/异常回退
 *   - 整桥集成（假 OneBot + 合成模型，不连接真实 QQ）：
 *     冷档 =1 只发 send_poke（参数正确、不发消息、不写群聊历史）
 *     冷档 =0 只发文字
 *     越界 5 / -5 分别夹取为 1 / 0
 *     send_poke 返回失败时冷档回退文字且进程不崩
 *     温档命中固定只回戳（即使 pokeBackProbability=0），失败也不回退文字
 *
 * 运行：node scripts/poke-back-selftest.ts
 */
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { WebSocketServer, type WebSocket } from "ws";
import { pokeBack, resolvePokeSettings, shouldPokeBack } from "../src/poke.ts";

const BOT = "1802956138";
const ENT_GROUP = "1126132535";
const USER_A = "10001";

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

// ── 1. 配置默认值与夹取 ──
const defaults = resolvePokeSettings(undefined);
assert.equal(defaults.coldProbability, 0.6, "冷档默认 0.6");
assert.equal(defaults.warmProbability, 0.3, "温档默认 0.3");
assert.equal(defaults.pokeBackProbability, 0.5, "回戳默认 0.5");
assert.equal(defaults.warmAt, 2);
assert.equal(defaults.hotAt, 4);
assert.equal(defaults.windowMs, 600_000);
assert.equal(defaults.silentMs, 1_800_000);
assert.equal(defaults.groupCooldownMs, 60_000);
assert.equal(resolvePokeSettings({}).pokeBackProbability, 0.5);
assert.equal(resolvePokeSettings({ pokeBackProbability: 2 }).pokeBackProbability, 1, "上限夹到 1");
assert.equal(resolvePokeSettings({ pokeBackProbability: -1 }).pokeBackProbability, 0, "下限夹到 0");
assert.equal(resolvePokeSettings({ pokeBackProbability: Number.NaN }).pokeBackProbability, 0.5, "NaN 回退默认");
assert.equal(resolvePokeSettings({ pokeBackProbability: 0 }).pokeBackProbability, 0);
assert.equal(resolvePokeSettings({ pokeBackProbability: 0.25 }).pokeBackProbability, 0.25);
assert.equal(resolvePokeSettings({ coldProbability: 2 }).coldProbability, 1);
assert.equal(resolvePokeSettings({ warmProbability: -1 }).warmProbability, 0);
console.log("PASS config: 冷/温/回戳概率默认 0.6/0.3/0.5，越界夹到 0~1");

// ── 2. 掷骰边界 ──
assert.equal(shouldPokeBack(0, () => 0), false, "概率 0 永不回戳（含 roll=0）");
assert.equal(shouldPokeBack(1, () => 0.999999), true, "概率 1 必回戳");
assert.equal(shouldPokeBack(0.5, () => 0.4999), true);
assert.equal(shouldPokeBack(0.5, () => 0.5), false, "边界 0.5 不算命中");
console.log("PASS roll: 概率 0/1 与边界语义正确");

// ── 3. 回戳失败处理（成功 / API 拒绝 / 抛异常）──
const target = { groupId: ENT_GROUP, userId: USER_A, nickname: "甲" };
const logs: string[] = [];
assert.equal(await pokeBack(target, async () => ({ status: "ok", retcode: 0 }), (m) => logs.push(m)), true);
assert.equal(logs.length, 1);
assert.match(logs[0], new RegExp(`群 ${ENT_GROUP}.*用户 ${USER_A}`));
assert.doesNotMatch(logs[0], /甲/, "日志只记群号与用户号");
assert.equal(await pokeBack(target, async () => ({ status: "failed", retcode: 1200 }), (m) => logs.push(m)), false);
assert.match(logs[1], /回戳失败/);
assert.equal(await pokeBack(target, async () => { throw new Error("boom"); }, (m) => logs.push(m)), false,
  "抛异常不冒泡，返回 false");
assert.match(logs[2], /回戳异常/);
console.log("PASS pokeBack: 成功返回 true；非 ok/retcode 非 0/抛异常都返回 false 并记日志");

// ── 4. 整桥集成：假 OneBot + 合成模型 ──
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
let pokeMode: "ok" | "reject" = "ok";
let counter = 0;

server.on("connection", (ws) => {
  socket = ws;
  ws.on("message", (raw) => {
    const request = JSON.parse(String(raw));
    let data: any = {};
    let status = "ok";
    let retcode = 0;
    if (request.action === "get_group_list" || request.action === "get_group_member_list") data = [];
    if (request.action === "get_group_info") data = { group_name: "戳戳测试群" };
    if (request.action === "send_poke") {
      pokeRequests.push(request);
      if (pokeMode === "reject") {
        status = "failed";
        retcode = 1200;
      }
    } else if (request.action.startsWith("send_")) {
      sent.push(request);
      data = { message_id: ++counter, forward_id: `fixture-${counter}` };
    }
    ws.send(JSON.stringify({ status, retcode, echo: request.echo, data }));
  });
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!check()) {
    if (activeChild && activeChild.exitCode !== null) throw new Error(`bridge exited: ${activeOutput.slice(-3000)}`);
    if (Date.now() > deadline) throw new Error(`${label} timed out: ${activeOutput.slice(-3000)}`);
    await sleep(20);
  }
}

const textOf = (request: any): string => JSON.stringify(request.params);
const pokeCallsFile = (dir: string) => path.join(dir, "poke-calls.jsonl");
const chatFiles = (dir: string): string[] => {
  const chatDir = path.join(dir, "memory", "group-chat");
  return existsSync(chatDir) ? readdirSync(chatDir).filter((f) => f.startsWith(ENT_GROUP)) : [];
};

interface Bridge {
  dir: string;
  child: ReturnType<typeof spawn>;
  output: () => string;
}

async function startBridge(pokeOverrides: Record<string, unknown>): Promise<Bridge> {
  const dir = mkdtempSync(path.join(root, ".poke-back-selftest-"));
  cpSync(path.join(root, "src"), path.join(dir, "src"), { recursive: true });
  mkdirSync(path.join(dir, "schedule"));
  cpSync(path.join(root, "schedule", "zf.ts"), path.join(dir, "schedule", "zf.ts"));
  mkdirSync(path.join(dir, "sandbox"));
  mkdirSync(path.join(dir, "stickers"));
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(path.join(dir, "modes.json"), JSON.stringify({ entertainment: { groups: [ENT_GROUP] } }));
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
        windowMs: 600_000,
        silentMs: 1_800_000,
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
  pokeMode = "ok";
  const child = spawn(process.execPath, [path.join(dir, "src", "main.ts")], {
    cwd: dir, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  });
  activeChild = child;
  activeOutput = "";
  child.stdout!.on("data", (chunk) => { activeOutput += String(chunk); });
  child.stderr!.on("data", (chunk) => { activeOutput += String(chunk); });
  await waitFor(() => !!socket && socket.readyState === 1, `connect(${dir})`);
  return { dir, child, output: () => activeOutput };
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

function emitPoke(userId = USER_A): void {
  socket!.send(JSON.stringify(pokeNotice({
    user_id: Number(userId),
    sender_id: Number(userId),
    sender: { nickname: "甲" },
  })));
}

const started: Bridge[] = [];
try {
  // 4.1 冷档概率 1：只回戳，不发消息，不写群聊历史；群冷却照常记账
  {
    const b = await startBridge({ pokeBackProbability: 1 });
    started.push(b);
    emitPoke();
    await waitFor(() => pokeRequests.length === 1, "first poke back");
    await sleep(500);
    assert.equal(pokeRequests.length, 1);
    assert.equal(String(pokeRequests[0].action), "send_poke");
    assert.equal(String(pokeRequests[0].params.group_id), ENT_GROUP, "group_id 是群号");
    assert.equal(String(pokeRequests[0].params.user_id), USER_A, "user_id 是戳我的人");
    assert.equal(sent.length, 0, "回戳成功后不调用 send_msg");
    assert.equal(existsSync(pokeCallsFile(b.dir)), false, "回戳路径不调用模型");
    assert.deepEqual(chatFiles(b.dir), [], "回戳路径不写群聊历史");
    assert.match(b.output(), /\[poke\] 已回戳 -> 群 1126132535，用户 10001/);
    assert.equal(b.child.exitCode, null, "回戳后桥接仍存活");

    // 决策命中即记账；第二次已是温档（warmProbability=0）被跳过，不会重复回戳
    emitPoke();
    await waitFor(() => b.output().includes("（probability）"), "second poke skip log");
    await sleep(300);
    assert.equal(pokeRequests.length, 1, "第二次（温档未命中）不重复回戳");
    assert.equal(sent.length, 0);
    console.log("PASS main: 冷档 pokeBackProbability=1 只发 send_poke（参数正确），不发消息、不写 chat.jsonl");
    await stopBridge(b);
    started.pop();
  }

  // 4.2 冷档概率 0：只发文字，不调用 send_poke
  {
    const b = await startBridge({ pokeBackProbability: 0 });
    started.push(b);
    emitPoke();
    await waitFor(() => sent.some((s) => textOf(s).includes("poke-answer:1")), "text reply");
    await sleep(300);
    assert.equal(pokeRequests.length, 0, "概率 0 不调用 send_poke");
    assert.equal(sent.length, 1);
    assert.ok(chatFiles(b.dir).length > 0, "文字路径照旧写群聊历史");
    assert.equal(b.child.exitCode, null);
    console.log("PASS main: 冷档 pokeBackProbability=0 只发文字，不调用 send_poke");
    await stopBridge(b);
    started.pop();
  }

  // 4.3 越界 5：夹取为 1 → 只回戳
  {
    const b = await startBridge({ pokeBackProbability: 5 });
    started.push(b);
    emitPoke();
    await waitFor(() => pokeRequests.length === 1, "clamped-high poke back");
    await sleep(300);
    assert.equal(sent.length, 0);
    assert.equal(String(pokeRequests[0].params.user_id), USER_A);
    assert.deepEqual(chatFiles(b.dir), []);
    console.log("PASS main: pokeBackProbability=5 夹取为 1，走回戳");
    await stopBridge(b);
    started.pop();
  }

  // 4.4 越界 -5：夹取为 0 → 只发文字
  {
    const b = await startBridge({ pokeBackProbability: -5 });
    started.push(b);
    emitPoke();
    await waitFor(() => sent.some((s) => textOf(s).includes("poke-answer:1")), "clamped-low text reply");
    await sleep(300);
    assert.equal(pokeRequests.length, 0, "夹取为 0 不调用 send_poke");
    console.log("PASS main: pokeBackProbability=-5 夹取为 0，走文字");
    await stopBridge(b);
    started.pop();
  }

  // 4.5 冷档 send_poke 失败 → 回退文字，进程不崩
  {
    const b = await startBridge({ pokeBackProbability: 1 });
    started.push(b);
    pokeMode = "reject";
    emitPoke();
    await waitFor(() => sent.some((s) => textOf(s).includes("poke-answer:1")), "fallback text after failed poke");
    await sleep(300);
    assert.equal(pokeRequests.length, 1, "失败时仍尝试过回戳");
    assert.equal(sent.length, 1, "回戳失败后回退发文字");
    assert.match(b.output(), /\[poke\] 回戳失败 -> 群 1126132535，用户 10001/);
    assert.equal(b.child.exitCode, null, "回戳失败后桥接仍存活");
    assert.doesNotMatch(b.output(), /ReferenceError|TypeError|ERR_MODULE_NOT_FOUND/);
    console.log("PASS main: 冷档 send_poke 返回失败时回退文字，进程不崩");
    await stopBridge(b);
    started.pop();
  }

  // 4.6 温档命中固定只回戳，即使 pokeBackProbability=0
  {
    const b = await startBridge({ warmProbability: 1, pokeBackProbability: 0 });
    started.push(b);
    emitPoke();
    await waitFor(() => sent.some((s) => textOf(s).includes("poke-answer:1")), "cold first text");
    assert.equal(pokeRequests.length, 0, "冷档 pokeBackProbability=0 不回戳");

    emitPoke();
    await waitFor(() => pokeRequests.length === 1, "warm poke back");
    await sleep(300);
    assert.equal(sent.length, 1, "温档只回戳，不追加文字");
    assert.equal(String(pokeRequests[0].params.user_id), USER_A);
    assert.equal(b.child.exitCode, null);
    console.log("PASS main: 温档命中只回戳（忽略 pokeBackProbability=0），不调用 send_msg");
    await stopBridge(b);
    started.pop();
  }

  // 4.7 温档回戳失败也不回退文字
  {
    const b = await startBridge({ warmProbability: 1, pokeBackProbability: 0 });
    started.push(b);
    emitPoke();
    await waitFor(() => sent.some((s) => textOf(s).includes("poke-answer:1")), "cold first text");
    pokeMode = "reject";
    emitPoke();
    await waitFor(() => b.output().includes("温档回戳失败，不再发文字"), "warm poke failure log");
    await sleep(400);
    assert.equal(pokeRequests.length, 1, "温档仍尝试过回戳");
    assert.equal(sent.length, 1, "温档回戳失败后不补发文字");
    assert.equal(b.child.exitCode, null, "温档回戳失败后桥接仍存活");
    assert.doesNotMatch(b.output(), /ReferenceError|TypeError|ERR_MODULE_NOT_FOUND/);
    console.log("PASS main: 温档回戳失败只记日志，不回退文字/语音");
    await stopBridge(b);
    started.pop();
  }

  console.log("poke-back-selftest: all passed（纯逻辑 + 临时项目 + 假 OneBot + 合成模型；未连接真实 QQ）");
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
