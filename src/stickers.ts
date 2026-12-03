/**
 * 娱乐模式表情包：本地素材目录 + 清单文件。
 *
 * 图片放 stickers/，清单写 stickers/manifest.json：
 *   { "version": 1, "stickers": [ { "id": "", "file": "", "name": "", "description": "" } ] }
 * 仅娱乐模式使用。模型只看到 id、名称和场景描述，按聊天意图挑 ID；
 * 桥接校验后发送原文件字节（文件缺失/坏清单/发送被拒时安全回退纯文字）。
 */

import path from "node:path";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import type { MessageSegment } from "./onebot.ts";

export interface StickerEntry {
  /** 小写英文、数字、下划线或连字符，模型用它来选择 */
  id: string;
  /** 素材目录内的文件名 */
  file: string;
  /** 给模型看的中文名 */
  name: string;
  /** 使用场景描述（选图依据） */
  description: string;
  /** 解析后的绝对路径 */
  path: string;
}

export interface EntertainmentReply {
  valid: boolean;
  text: string;
  sticker: string | null;
}

const MAX_FILE_BYTES = 8 * 1024 * 1024; // 单文件不超过 8 MiB
const EXT_RE = /\.(?:png|jpe?g|gif)$/i;
const ID_RE = /^[a-z0-9_-]+$/;
const SEND_COOLDOWN_MS = 60_000; // 刚发过图：60 秒内不再发图（避免连发图片）
const REPEAT_COOLDOWN_MS = 600_000; // 同一个 ID：10 分钟内不重复

interface GroupState {
  lastSentAt: number;
  sentIds: Map<string, number>;
}

export class StickerLibrary {
  private readonly dir: string;
  private readonly states = new Map<string, GroupState>();

  constructor(dir: string) {
    this.dir = dir;
  }

  /** 本轮可用的表情包（按群过滤冷却）。 */
  available(gid: string, now: number = Date.now()): StickerEntry[] {
    const st = this.state(gid, now);
    if (now - st.lastSentAt < SEND_COOLDOWN_MS) return [];
    return this.load().filter((e) => now - (st.sentIds.get(e.id) ?? 0) >= REPEAT_COOLDOWN_MS);
  }

  /**
   * 读取选中的素材，生成图片消息段（base64 发送原文件字节，GIF 不做转码）。
   * 文件被删/被换会抛错，由调用方回退纯文字。
   */
  image(entry: StickerEntry): MessageSegment {
    const buf = readFileSync(entry.path);
    if (buf.length === 0 || buf.length > MAX_FILE_BYTES) throw new Error(`表情包文件异常: ${entry.id}`);
    return { type: "image", data: { file: "base64://" + buf.toString("base64") } };
  }

  /** 表情包真正发出后记账（stickerId 为 null 表示本轮没发图）。 */
  recordSent(gid: string, stickerId: string | null, ts: number): void {
    const st = this.state(gid, ts);
    if (!stickerId) return;
    st.lastSentAt = ts;
    st.sentIds.set(stickerId, ts);
  }

  private state(gid: string, now: number): GroupState {
    let st = this.states.get(gid);
    if (!st) {
      st = { lastSentAt: 0, sentIds: new Map() };
      this.states.set(gid, st);
    }
    for (const [id, ts] of st.sentIds) if (now - ts >= REPEAT_COOLDOWN_MS) st.sentIds.delete(id);
    return st;
  }

  /**
   * 读取并校验清单：每次调用都重新读（改清单、换素材无需重启）。
   * 任何异常（目录缺失、坏 JSON、条目不合法）都按“没有表情包”处理，不让调用方兜底。
   */
  private load(): StickerEntry[] {
    try {
      const manifestPath = path.join(this.dir, "manifest.json");
      if (!existsSync(manifestPath)) return [];
      const raw = JSON.parse(readFileSync(manifestPath, "utf8")) as { version?: unknown; stickers?: unknown };
      if (raw?.version !== 1 || !Array.isArray(raw.stickers)) return [];
      const dirReal = realpathSync(this.dir);
      const out: StickerEntry[] = [];
      const seen = new Set<string>();
      for (const item of raw.stickers) {
        try {
          const entry = this.validate(item as Record<string, unknown>, dirReal, seen);
          if (entry) out.push(entry);
        } catch {
          /* 单条不合法只跳过这一条 */
        }
      }
      return out;
    } catch {
      return [];
    }
  }

  private validate(item: Record<string, unknown>, dirReal: string, seen: Set<string>): StickerEntry | null {
    const id = String(item?.id ?? "").trim();
    const file = String(item?.file ?? "").trim();
    if (!ID_RE.test(id) || seen.has(id) || !file || !EXT_RE.test(file)) return null;
    // 文件必须在素材目录内（用 realpath 判定，符号链接指向外面也不行）
    const fileReal = realpathSync(path.resolve(this.dir, file));
    const rel = path.relative(dirReal, fileReal);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
    const st = statSync(fileReal);
    if (!st.isFile() || st.size === 0 || st.size > MAX_FILE_BYTES) return null;
    seen.add(id);
    return {
      id,
      file,
      name: String(item?.name ?? "").trim() || id,
      description: String(item?.description ?? "").trim(),
      path: fileReal,
    };
  }
}

export const DEFAULT_STICKER_ONLY_PROBABILITY = 0.3;

/** 纯图概率：非数值或 NaN 用默认 0.3；结果夹在 0..1。 */
export function resolveStickerOnlyProbability(value: unknown): number {
  const n = typeof value === "number" && Number.isFinite(value) ? value : DEFAULT_STICKER_ONLY_PROBABILITY;
  return Math.min(1, Math.max(0, n));
}

const STICKER_REACTION = /^(?:哈{2,}|嘿{2,}|嘻{2,}|呜{2,}|哇+|咕+嘎+)[.!。！…~～]*$/;

/** 只有整句是笑声或感叹时，才可能用附带的图替代文字。 */
export function shouldSendStickerOnly(text: string, probability: number, random: () => number = Math.random): boolean {
  if (!STICKER_REACTION.test(text.trim())) return false;
  const p = resolveStickerOnlyProbability(probability);
  if (p <= 0) return false;
  if (p >= 1) return true;
  return random() < p;
}

const SILENCE_RE = /^这次不说了[。.!！]?$/;
/** 旧格式内部标注：[表情包:名称 (id)]，兼容半角/全角括号与中英文冒号 */
const ANNOTATION_RE = /[\[［【]\s*表情包\s*[:：]\s*([^\]］】]*)[\]］】]/g;
/** 标注正文里的 “名称 (id)” 形式（名称可省、可为空） */
const ANNOTATION_ID_RE = /^(.*?)\s*[（(]\s*([a-z0-9_-]+)\s*[)）]$/i;
const BARE_ID_RE = /^[a-z0-9_-]+$/i;

/** 取标注正文里的 id：优先 “名称 (id)”，其次整段就是个 id；只有名称时返回 null。 */
function annotationId(body: string): string | null {
  const b = body.trim();
  const m = ANNOTATION_ID_RE.exec(b);
  if (m) return m[2].toLowerCase();
  return BARE_ID_RE.test(b) ? b.toLowerCase() : null;
}

/**
 * 剥离 text 里的内部标注（旧格式回喂污染的产物），返回纯文本与命中的候选 ID。
 * 只有 id 命中本轮候选才选图（名称只当提示，不强行选图）；没有标注时原样返回，不做任何清洗。
 */
function stripAnnotations(text: string, ids: ReadonlySet<string>): { text: string; sticker: string | null } {
  let hit: string | null = null;
  const cleaned = text.replace(ANNOTATION_RE, (_all, body: string) => {
    const id = annotationId(String(body ?? ""));
    if (id && !hit && ids.has(id)) hit = id;
    return "";
  });
  if (cleaned === text) return { text, sticker: null };
  return { text: cleaned.replace(/[ \t]{2,}/g, " ").trim(), sticker: hit };
}

/**
 * 解析娱乐模式的回复协议：
 *   - 合法 JSON {"text":"…","sticker":"id"|null} → 用协议字段（sticker 是否在候选里由调用方校验）
 *   - 纯文本按老格式兜底（模型没按协议输出时照常发）；“这次不说了” = 沉默
 *   - 看起来是 JSON（含 {）但解析不了 → 整条作废：宁可不发，也不把半截 JSON 发进群
 *   - 兜底：模型把 “[表情包:名称 (id)]” 这类内部标注写进 text 时一律剥离；
 *     标注里的 id 命中 candidates 才当选中该图，否则只洗文本、sticker 保持 null，绝不原样发进群
 */
export function parseEntertainmentReply(raw: string, candidates: readonly { id: string }[] = []): EntertainmentReply {
  const t = String(raw ?? "").trim();
  if (!t || SILENCE_RE.test(t)) return { valid: true, text: "", sticker: null };
  const ids = new Set(candidates.map((c) => c.id));
  if (t.includes("{")) {
    const cleaned = t.replace(/^```[a-zA-Z]*\s*/, "").replace(/\s*```$/, "").trim();
    let obj: unknown;
    try {
      obj = JSON.parse(cleaned);
    } catch {
      return { valid: false, text: "", sticker: null };
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return { valid: false, text: "", sticker: null };
    const rec = obj as { text?: unknown; sticker?: unknown };
    const fallback = stripAnnotations(typeof rec.text === "string" ? rec.text : "", ids);
    const sk = typeof rec.sticker === "string" ? rec.sticker.trim() : "";
    // 协议字段优先；它没给图（null/缺失）时才认标注里的候选 ID
    return { valid: true, text: fallback.text, sticker: (sk && sk !== "null" ? sk : null) ?? fallback.sticker };
  }
  const fallback = stripAnnotations(t, ids);
  if (SILENCE_RE.test(fallback.text)) return { valid: true, text: "", sticker: null };
  return { valid: true, text: fallback.text, sticker: fallback.sticker };
}

/** 拼给模型的回复协议说明与本轮可选表情包清单。 */
export function stickerPrompt(choices: StickerEntry[], addressed = false): string {
  const list = choices.length
    ? `本轮可选表情包：\n${choices.map((s) => `- ${s.id}（${s.name}）${s.description ? `：${s.description}` : ""}`).join("\n")}\n`
    : `本轮没有可用表情包。\n`;
  const pick = choices.length ? "sticker 只能为上述 ID 或 null" : "sticker 只能为 null";
  const rules = addressed
    ? `这轮有人点名找你，必须在 text 里回应本次发言。遇到提问、介绍、讨论或请求时，先把答案、看法或结果说清楚，即使对方没用问号也一样。表情包可以配在回应后。语音或模式切换工具已成功发出回复时，本轮输出空 text 和 null sticker。`
    : `有合适的时机才接话。涉及提问、解释或讨论时，在 text 里写清你的回答或看法。遇到玩笑或轻松闲聊，只想笑一下或感叹时，也在 text 里写出自然的反应（如「哈哈哈」），再按语境选图。text 留空只用于沉默，此时 sticker 为 null。`;
  return (
    `\n[回复协议] 本轮只返回一个 JSON 对象：{"text":"要说的话","sticker":null}，不要代码围栏或解释。` +
    `text 只能是要说的话本身（纯文本）：禁止写 "[表情包:…]"、"表情包:…"、"（表情包）" 之类的内部标注，` +
    `那是内部协议，发到群里会被当成乱码；选图只走 sticker 字段，绝不把标注写进 text。` +
    `text 是自然的纯文本；${pick}，不能写路径或 URL。没有贴切的图就正常说话，别按关键词机械选图。` +
    `${rules}\n${list}`
  );
}
