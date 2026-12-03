// 冒烟测试用的假 pi：把收到的 prompt 记到 SMOKE_CALLS，按 prompt 里的标记返回协议 JSON。
// 标记用专属英文 token，避免和提示词正文里的中文词（如“选图”）碰撞。
const args = process.argv.slice(2);
const prompt = args[args.length - 1] ?? "";
if (process.env.SMOKE_CALLS) {
  const { appendFileSync } = await import("node:fs");
  appendFileSync(process.env.SMOKE_CALLS, JSON.stringify({ prompt }) + "\n");
}
let out = "咕嘎接一句";
if (prompt.startsWith("[补答本轮群聊]")) out = '{"text":"我是香企鹅，平时在群里帮忙答疑和查课表。","sticker":null}';
else if (prompt.includes("SMOKE_BAD")) out = '{"text":';
else if (prompt.includes("SMOKE_SILENCE")) out = '{"text":"","sticker":null}';
else if (prompt.includes("SMOKE_UNKNOWN")) out = '{"text":"安全文字","sticker":"nope"}';
else if (prompt.includes("SMOKE_MISSING")) out = '{"text":"回退吧","sticker":"bubble"}';
else if (prompt.includes("SMOKE_PICK")) out = '{"text":"配个图","sticker":"happy"}';
else if (prompt.includes("SMOKE_LAUGH")) out = '{"text":"哈哈哈","sticker":"happy"}';
else if (prompt.includes("SMOKE_DISCUSS")) out = '{"text":"我觉得可以先做个小范围测试。","sticker":"happy"}';
else if (prompt.includes("SMOKE_INTRO")) out = '{"text":"我是香企鹅，平时帮大家查课表。","sticker":"happy"}';
else if (prompt.includes("SMOKE_PURE_IMAGE")) out = '{"text":"","sticker":"happy"}';
else if (prompt.includes("SMOKE_GONE")) out = '{"text":"还是说话","sticker":"gone"}';
else if (prompt.includes("SMOKE_HELLO")) out = '{"text":"在呢在呢","sticker":null}';
else if (prompt.includes("SMOKE_BARE")) out = '{"text":"接着上文说","sticker":null}';
console.log(out);
