// Records a real PowerShell + pi session in a ConPTY into an asciicast v2 file.
// Usage: node record.mjs take1   -> takes/take1.cast and takes/take1.marks.json
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import pty from "@lydell/node-pty";
import xh from "@xterm/headless";

const here = path.dirname(fileURLToPath(import.meta.url));
const name = process.argv[2] ?? "take";
const COLS = 110, ROWS = 32;
const PROMPT = "Run make test, fix whatever fails in src/, and run it again.";

// Fresh project for every take.
const project = path.join(here, "demo-project");
rmSync(project, { recursive: true, force: true });
cpSync(path.join(here, "pristine"), project, { recursive: true });
if (!readFileSync(path.join(project, "src/slug.py"), "utf8").includes("    return s\n")) throw new Error("slug.py is not the buggy version");

const term = new xh.Terminal({ cols: COLS, rows: ROWS, allowProposedApi: true, scrollback: 0 });
const env = { ...process.env, PI_SKIP_VERSION_CHECK: "1", TERM: "xterm-256color", COLORTERM: "truecolor" };
const p = pty.spawn("powershell.exe", ["-NoLogo", "-NoProfile", "-NoExit", "-Command", "function prompt { 'PS demo-project> ' }"],
  { name: "xterm-256color", cols: COLS, rows: ROWS, cwd: project, env });

const t0 = process.hrtime.bigint();
const now = () => Number(process.hrtime.bigint() - t0) / 1e9;
const events = [], marks = {};
let lastOut = 0;
p.onData((d) => { events.push([now(), "o", d]); term.write(d); lastOut = now(); });
const mark = (k) => { marks[k] = +now().toFixed(3); console.log(`[${marks[k].toFixed(1)}s] ${k}`); };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const screen = () => {
  const b = term.buffer.active, out = [];
  for (let y = 0; y < ROWS; y++) out.push(b.getLine(b.viewportY + y)?.translateToString(true) ?? "");
  return out.join("\n");
};
async function waitFor(pred, timeoutMs, what) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) { if (pred(screen())) return; await sleep(100); }
  console.log(screen());
  throw new Error(`timeout waiting for ${what}`);
}
const quietFor = async (sec, timeoutMs) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end && now() - lastOut < sec) await sleep(100);
};
async function type(s) {
  for (const c of s) {
    p.write(c);
    await sleep(c === " " ? 70 + Math.random() * 60 : 38 + Math.random() * 45);
  }
}

try {
  await waitFor((s) => s.includes("PS demo-project>"), 15000, "PowerShell prompt");
  await sleep(1200);
  mark("ps_typing");
  await type("make test");
  await sleep(350);
  p.write("\r");
  await waitFor((s) => s.includes("FullyQualifiedErrorId"), 15000, "PowerShell error");
  mark("powershell_error");
  await sleep(2500);

  await type("pi -ns -e ../../../pi-linux");
  await sleep(350);
  p.write("\r");
  mark("pi_launch");
  await waitFor((s) => s.includes("v1.5.0") && s.includes("gpt-6-sol"), 30000, "pi TUI");
  mark("pi_ready");
  await sleep(1500);

  await type(PROMPT);
  await sleep(700);
  p.write("\r");
  mark("prompt_submitted");
  await waitFor((s) => /2 passed, 0 failed/.test(s), 300000, "passing rerun");
  mark("saw_pass");
  // The agent is done when output has been quiet for a while after the pass.
  await quietFor(8, 240000);
  mark("agent_idle");
  console.log(screen());
  await sleep(1000);

  await type("!uname -a");
  await sleep(500);
  p.write("\r");
  mark("uname_submitted");
  await waitFor((s) => s.includes("aarch64 GNU/Linux"), 60000, "uname output");
  mark("uname_output");
  await sleep(4000);
  mark("end");

  await type("/quit");
  p.write("\r");
  await waitFor(() => term.buffer.active.type === "normal", 20000, "pi exit");
  await sleep(800);
} catch (e) {
  console.error(e.message);
  marks.error = e.message;
} finally {
  p.write("exit\r");
  await sleep(1000);
  try { p.kill(); } catch {}
  mkdirSync(path.join(here, "takes"), { recursive: true });
  const header = { version: 2, width: COLS, height: ROWS, timestamp: Math.floor(Date.now() / 1000), env: { TERM: "xterm-256color" }, title: "pi-linux" };
  writeFileSync(path.join(here, "takes", `${name}.cast`), [JSON.stringify(header), ...events.map((e) => JSON.stringify(e))].join("\n") + "\n");
  writeFileSync(path.join(here, "takes", `${name}.marks.json`), JSON.stringify(marks, null, 2) + "\n");
  writeFileSync(path.join(here, "takes", `${name}.final-screen.txt`), screen());
  console.log(`${events.length} events, ${now().toFixed(1)}s`);
  process.exit(0);
}
