// Prints the screen of a cast at given times: node replay.mjs takes/x.cast 10 20 30
import { readFileSync } from "node:fs";
import xh from "@xterm/headless";
const [castPath, ...times] = process.argv.slice(2);
const lines = readFileSync(castPath, "utf8").trim().split("\n");
const h = JSON.parse(lines[0]);
const ev = lines.slice(1).map((l) => JSON.parse(l));
const term = new xh.Terminal({ cols: h.width, rows: h.height, allowProposedApi: true, scrollback: 0 });
const w = (d) => new Promise((r) => term.write(d, r));
let i = 0;
for (const t of times.map(Number)) {
  while (i < ev.length && ev[i][0] <= t) await w(ev[i++][2]);
  const b = term.buffer.active, out = [];
  for (let y = 0; y < h.height; y++) out.push(b.getLine(b.viewportY + y)?.translateToString(true) ?? "");
  console.log(`==== t=${t}\n` + out.join("\n").replace(/\n+$/, ""));
}
