/**
 * 娱乐模式·被戳一戳（NapCat 的 poke 通知）。
 *
 * NapCat 上报形如：
 *   { post_type: "notice", notice_type: "notify", sub_type: "poke",
 *     user_id, target_id, group_id?, sender_id, time }
 * 只有 target_id 等于机器人自己才算「戳我」；用户互戳、私聊（无 group_id）一律不处理。
 *
 * 触发策略（全部可由 config.entertainment.poke 调整）：
 *   - 同一用户在同一群的被戳次数按 windowMs（默认 10 分钟）滚动计数；
 *   - 冷档（0~1 次）：按 coldProbability（默认 0.6）回应，首次被戳必回；
 *   - 温档（warmAt~hotAt-1 次，默认 2~3 次）：按 warmProbability（默认 0.3）
 *     回应，且命中后只回戳对方，不发文字、不发语音；
 *   - 热档（≥ hotAt，默认 4 次）：完全不回应，并让该用户在该群进入 silentMs
 *     （默认 30 分钟）的安静期；安静期内该用户在本群戳都不回应，
 *     结束后本群窗口重新计数（该用户在其他群的判定不受影响）；
 *   - 同一群 groupCooldownMs（默认 60 秒）内最多回一次，优先于以上所有判定；
 *   - 冷档确定回应后再按 pokeBackProbability（默认 0.5）掷一次：命中只回戳
 *     对方，不发消息；未命中走文字回复。
 *
 * 「首次」、滚动窗口与安静期都只记在进程内存里：桥接重启后重置——重启后该
 * 用户在该群的下一次戳会被当成首次，再触发一次「必回」；窗口与安静期一并清空。
 * 状态规模上限是「不同群 × 不同用户」的规模，不做额外淘汰。
 */

import { normalReplyText } from "./reply-policy.ts";

export const POKE_DEFAULTS = {
  coldProbability: 0.6,
  warmProbability: 0.3,
  pokeBackProbability: 0.5,
  warmAt: 2,
  hotAt: 4,
  windowMs: 10 * 60_000,
  silentMs: 30 * 60_000,
  groupCooldownMs: 60_000,
  timeoutMs: 20_000,
  maxChars: 40,
  fallbackText: "哎哟，戳我干嘛，有话直说呗。",
} as const;

/** config.json 里 entertainment.poke 的原始形状。 */
export interface PokeConfigRaw {
  enabled?: boolean;
  /** 冷档（窗口内 0~1 次）回应概率 */
  coldProbability?: number;
  /** 温档（warmAt~hotAt-1 次）回应概率；命中后只回戳 */
  warmProbability?: number;
  /** 冷档回应形态：命中则只回戳对方，不发消息 */
  pokeBackProbability?: number;
  /** 进入温档的次数阈值（含） */
  warmAt?: number;
  /** 进入热档的次数阈值（含），必须大于 warmAt */
  hotAt?: number;
  /** 滚动计数窗口（毫秒） */
  windowMs?: number;
  /** 热档后的安静期（毫秒） */
  silentMs?: number;
  groupCooldownMs?: number;
  timeoutMs?: number;
  maxChars?: number;
  fallbackText?: string;
}

/** 补齐默认值、夹取范围后的可用参数。 */
export interface PokeSettings {
  enabled: boolean;
  coldProbability: number;
  warmProbability: number;
  pokeBackProbability: number;
  warmAt: number;
  hotAt: number;
  windowMs: number;
  silentMs: number;
  groupCooldownMs: number;
  timeoutMs: number;
  maxChars: number;
  fallbackText: string;
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** 毫秒参数：0 合法（关闭该冷却），负数/NaN 回退默认值。 */
function nonNegativeMs(value: unknown, fallback: number): number {
  const n = finiteNumber(value, fallback);
  return n >= 0 ? n : fallback;
}

/** 正整数参数（窗口、安静期、档位阈值）：0/负数/小数/NaN 一律回退默认值。 */
function positiveInt(value: unknown, fallback: number): number {
  const n = finiteNumber(value, fallback);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/**
 * 解析配置。缺省段或字段时用默认值；概率夹到 0~1，冷却允许 0，
 * 窗口/安静期/档位阈值必须是正整数；hotAt 必须大于 warmAt，否则两项都回落默认。
 * 超时/字数必须为正，兜底句为空则用默认短句。
 */
export function resolvePokeSettings(raw: PokeConfigRaw | undefined): PokeSettings {
  const fallbackText = typeof raw?.fallbackText === "string" ? raw.fallbackText.trim() : "";
  let warmAt = positiveInt(raw?.warmAt, POKE_DEFAULTS.warmAt);
  let hotAt = positiveInt(raw?.hotAt, POKE_DEFAULTS.hotAt);
  if (hotAt <= warmAt) {
    warmAt = POKE_DEFAULTS.warmAt;
    hotAt = POKE_DEFAULTS.hotAt;
  }
  return {
    enabled: raw?.enabled !== false,
    coldProbability: clamp01(finiteNumber(raw?.coldProbability, POKE_DEFAULTS.coldProbability)),
    warmProbability: clamp01(finiteNumber(raw?.warmProbability, POKE_DEFAULTS.warmProbability)),
    pokeBackProbability: clamp01(finiteNumber(raw?.pokeBackProbability, POKE_DEFAULTS.pokeBackProbability)),
    warmAt,
    hotAt,
    windowMs: positiveInt(raw?.windowMs, POKE_DEFAULTS.windowMs),
    silentMs: positiveInt(raw?.silentMs, POKE_DEFAULTS.silentMs),
    groupCooldownMs: nonNegativeMs(raw?.groupCooldownMs, POKE_DEFAULTS.groupCooldownMs),
    timeoutMs: Math.max(1, finiteNumber(raw?.timeoutMs, POKE_DEFAULTS.timeoutMs)),
    maxChars: Math.max(1, Math.floor(finiteNumber(raw?.maxChars, POKE_DEFAULTS.maxChars))),
    fallbackText: fallbackText || POKE_DEFAULTS.fallbackText,
  };
}

export interface PokeTarget {
  groupId: string;
  /** 戳机器人的人 */
  userId: string;
  /** sender.card 或 sender.nickname，可能为空 */
  nickname: string;
}

/**
 * 解析 poke 通知，只接受「在群里戳机器人」。其余情况（互戳、私聊、自己戳自己、
 * 缺字段、非 poke 通知）返回 null。
 */
export function parsePokeEvent(event: Record<string, unknown>, selfId: string): PokeTarget | null {
  if (event.post_type !== "notice" || event.notice_type !== "notify" || event.sub_type !== "poke") {
    return null;
  }
  const groupId = String(event.group_id ?? "");
  const userId = String(event.user_id ?? "");
  const targetId = String(event.target_id ?? "");
  if (!/^\d+$/.test(groupId) || !/^\d+$/.test(userId) || !/^\d+$/.test(targetId)) return null;
  // 私聊没有 group_id；用户互戳的 target 不是机器人；自己戳自己也没必要回。
  if (!selfId || targetId !== String(selfId) || userId === targetId) return null;
  const sender = (event.sender ?? {}) as { card?: unknown; nickname?: unknown };
  const nickname = String(sender.card || sender.nickname || "").trim();
  return { groupId, userId, nickname };
}

export interface PokeGateOptions {
  selfId: string;
  /** 复用 modes.json 的娱乐模式判定，不另造模式开关 */
  isEntertainment: (groupId: string) => boolean;
  enabled?: boolean;
}

/** 完整门控：poke 解析 + 娱乐模式判定 + 功能开关。不满足返回 null，不产生副作用。 */
export function pokeIntent(event: Record<string, unknown>, options: PokeGateOptions): PokeTarget | null {
  if (options.enabled === false) return null;
  const poke = parsePokeEvent(event, options.selfId);
  if (!poke || !options.isEntertainment(poke.groupId)) return null;
  return poke;
}

export interface PokeReplyConfig {
  coldProbability: number;
  warmProbability: number;
  warmAt: number;
  hotAt: number;
  windowMs: number;
  silentMs: number;
  groupCooldownMs: number;
}

export type PokeDecision =
  | {
    action: "reply";
    /** cold=可走文字/语音；warm=只回戳 */
    tier: "cold" | "warm";
    first: boolean;
    /** 温档固定为 false，hot 判定由调用方据此不发文字 */
    allowText: boolean;
  }
  | { action: "skip"; reason: "group-cooldown" | "silent" | "hot" | "probability" };

/**
 * 触发、频率分档与冷却判定。
 *
 * 每次被戳先记入该用户在该群的滚动窗口；群冷却最优先，冷却期内的跳过不消耗
 * 「首次必回」，也不进入温/热档判定（但这次的戳仍计入窗口，冷却过后会体现出来）。
 * 达到 hotAt 时立即进入该用户在该群的安静期并清空本群窗口，安静期内本群的戳
 * 不再计数，结束后本群从零重新累计；该用户在其他群的窗口与安静期互不影响。
 *
 * 决策命中回复时立即记账（而不是等发送完成），避免连续戳时并发触发多条回复；
 * 代价是发送失败也算用掉这次群冷却。
 */
export class PokeScheduler {
  private readonly firstSeen = new Set<string>();
  private readonly lastGroupReply = new Map<string, number>();
  /** `${groupId}:${userId}` → 窗口内的被戳时间戳（升序） */
  private readonly pokes = new Map<string, number[]>();
  /** `${groupId}:${userId}` → 安静期截止时间（本群生效，不影响该用户在其他群） */
  private readonly silentUntil = new Map<string, number>();
  private readonly cfg: PokeReplyConfig;
  private readonly random: () => number;

  constructor(cfg: PokeReplyConfig, random: () => number = Math.random) {
    this.cfg = cfg;
    this.random = random;
  }

  decide(groupId: string, userId: string, now: number): PokeDecision {
    const key = `${groupId}:${userId}`;
    const recent = this.prune(key, now);
    const silentUntil = this.silentUntil.get(key);
    if (silentUntil !== undefined && now >= silentUntil) this.silentUntil.delete(key);
    const silent = silentUntil !== undefined && now < silentUntil;
    // 安静期内不累计次数，保证安静期结束后窗口从零开始。
    if (!silent) recent.push(now);

    const groupLast = this.lastGroupReply.get(groupId);
    if (groupLast !== undefined && now - groupLast < this.cfg.groupCooldownMs) {
      return { action: "skip", reason: "group-cooldown" };
    }
    if (silent) return { action: "skip", reason: "silent" };

    if (recent.length >= this.cfg.hotAt) {
      this.silentUntil.set(key, now + this.cfg.silentMs);
      // 只清本群窗口：该用户在其他群的计数不受影响。
      this.pokes.delete(key);
      return { action: "skip", reason: "hot" };
    }
    if (!this.firstSeen.has(key)) {
      this.firstSeen.add(key);
      this.markReplied(groupId, now);
      return { action: "reply", tier: "cold", first: true, allowText: true };
    }
    if (recent.length >= this.cfg.warmAt) {
      if (this.random() < this.cfg.warmProbability) {
        this.markReplied(groupId, now);
        return { action: "reply", tier: "warm", first: false, allowText: false };
      }
      return { action: "skip", reason: "probability" };
    }
    if (this.random() < this.cfg.coldProbability) {
      this.markReplied(groupId, now);
      return { action: "reply", tier: "cold", first: false, allowText: true };
    }
    return { action: "skip", reason: "probability" };
  }

  /** 丢弃窗口外的时间戳，返回该用户在该群的窗口数组（就地复用）。 */
  private prune(key: string, now: number): number[] {
    let list = this.pokes.get(key);
    if (!list) {
      list = [];
      this.pokes.set(key, list);
    }
    const cutoff = now - this.cfg.windowMs;
    let expired = 0;
    while (expired < list.length && list[expired] <= cutoff) expired++;
    if (expired > 0) list.splice(0, expired);
    return list;
  }

  private markReplied(groupId: string, now: number): void {
    this.lastGroupReply.set(groupId, now);
  }
}

/**
 * 已确定要回应后的第二次掷骰：命中则只回戳对方、不发消息。
 * 概率在配置解析时已夹到 0~1。
 */
export function shouldPokeBack(probability: number, random: () => number = Math.random): boolean {
  return random() < probability;
}

/** 回戳接口的最小返回形状（与 OneBotApiResult 兼容）。 */
export interface PokeBackApiResult {
  status?: string;
  retcode?: number;
}

/**
 * 回戳戳我的人（NapCat 的 send_poke）。成功返回 true；API 拒绝或抛异常时
 * 记一条只含群号/用户号的日志并返回 false，由调用方回退原文字回复路径。
 */
export async function pokeBack(
  target: PokeTarget,
  send: (groupId: string, userId: string) => Promise<PokeBackApiResult>,
  log: (message: string) => void,
): Promise<boolean> {
  try {
    const res = await send(target.groupId, target.userId);
    if (res.status !== "ok" || res.retcode !== 0) {
      log(`[poke] 回戳失败 -> 群 ${target.groupId}，用户 ${target.userId}: retcode=${res.retcode}`);
      return false;
    }
    log(`[poke] 已回戳 -> 群 ${target.groupId}，用户 ${target.userId}`);
    return true;
  } catch (err) {
    log(`[poke] 回戳异常 -> 群 ${target.groupId}，用户 ${target.userId}: ${err instanceof Error ? err.message : err}`);
    return false;
  }
}

export interface PokePromptInput {
  groupName: string;
  botNickname: string;
  /** 已格式化的发言人展示名，如「甲」或（QQ 12345） */
  userName: string;
  /** recentChatContext 的输出；占位串会被忽略 */
  recentChat?: string;
}

/** 让模型只回一句短话的提示词；不带工具、不带历史会话。 */
export function buildPokePrompt(input: PokePromptInput): string {
  const chat = input.recentChat && input.recentChat !== "(暂无记录)" && input.recentChat !== "(读取失败)"
    ? `\n[群里最近的聊天记录（“(你自己)”标记的是你说过的话）]\n${input.recentChat}\n`
    : "";
  return (
    `[娱乐模式·被戳一戳] 你是 QQ 群「${input.groupName}」里的成员「${input.botNickname}」，群友${input.userName}刚才戳了戳你。\n` +
    `用一句话回应这次「戳一戳」：像熟人之间的打趣，口语、简短（30 字以内），可以俏皮、可以有点小情绪（呆萌一点也行）；\n` +
    `不要客套、不要自我介绍、不要解释自己是机器人，不要 @ 对方，不要任何格式标记或引号。\n` +
    `只输出这一句话本身。${chat}`
  );
}

/**
 * 收尾模型输出：兼容偶发的内部 text/sticker 协议、Markdown 和整段多行，
 * 只取第一句可用的话，并按 maxChars 在标点处截断。
 */
export function cleanPokeReply(raw: string, maxChars = POKE_DEFAULTS.maxChars): string {
  const line = normalReplyText(raw ?? "", "")
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find(Boolean) ?? "";
  let text = line
    .replace(/^[`"'“”‘’「『]+/, "")
    .replace(/[`"'“”‘’」』]+$/, "")
    .replace(/^[-*·]\s+/, "")
    .replace(/\*\*/g, "")
    .trim();
  if (maxChars > 0 && text.length > maxChars) {
    const window = text.slice(0, maxChars);
    const marks = [...window.matchAll(/[，。！？!?；;、…~～]/g)];
    const cut = marks.length ? marks[marks.length - 1].index! + 1 : 0;
    text = (cut > 0 ? window.slice(0, cut) : window).replace(/[，。！？!?；;、…~～]+$/, "").trim();
  }
  return text;
}
