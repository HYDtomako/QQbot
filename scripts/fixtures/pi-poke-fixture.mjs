// 合成模型：被戳一戳的提示词走这里。第一次正常返回一句，第二次故意失败（验证本地兜底）。
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const prompt = args.at(-1) ?? "";
const isPoke = prompt.includes("[娱乐模式·被戳一戳]");
const callsFile = path.join(process.cwd(), "poke-calls.jsonl");
const previous = existsSync(callsFile)
  ? readFileSync(callsFile, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line))
  : [];

appendFileSync(
  callsFile,
  JSON.stringify({
    poke: isPoke,
    prompt,
    noTools: args.includes("--no-tools"),
    noSession: args.includes("--no-session"),
    session: args.includes("--session"),
  }) + "\n",
);

if (!isPoke) {
  console.log("answer:other");
  process.exit(0);
}
const pokeCalls = previous.filter((entry) => entry.poke).length;
if (pokeCalls === 1) {
  console.error("synthetic model failure");
  process.exit(1);
}
console.log(`poke-answer:${pokeCalls + 1}`);
