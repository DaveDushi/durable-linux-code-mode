// Spawns run-demo.sh and records every output chunk into an asciicast v2 file.
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const out = path.join(here, process.argv[2] ?? "run.cast");
const env = { ...process.env, FORCE_COLOR: "1", COLUMNS: "120", LINES: "34", TERM: "xterm-256color" };
delete env.NO_COLOR;

const events = [];
const t0 = process.hrtime.bigint();
const now = () => Number(process.hrtime.bigint() - t0) / 1e9;
const child = spawn("bash", ["run-demo.sh"], { cwd: root, env });
for (const s of [child.stdout, child.stderr]) {
  s.setEncoding("utf8");
  s.on("data", (d) => { events.push([now(), "o", d.replace(/\r?\n/g, "\r\n")]); process.stdout.write(d); });
}
child.on("close", (code) => {
  const header = { version: 2, width: 120, height: 34, timestamp: Math.floor(Date.now() / 1000), env: { TERM: "xterm-256color" }, title: "durable linux code mode" };
  writeFileSync(out, [JSON.stringify(header), ...events.map((e) => JSON.stringify(e))].join("\n") + "\n");
  console.error(`\nexit ${code}, ${events.length} events, ${now().toFixed(1)}s -> ${out}`);
});
