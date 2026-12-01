// Kill-and-resume test: N runs of the demo, each killed with SIGKILL one or more times at a
// different point, then resumed until it finishes. Passes when every run ends with exactly
// the five expected charges, an answer, and no divergence.
//   node scripts/stress.mjs [runs=20]      (DEMO_MODEL defaults to faux here)
import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";

const RUNS = Number(process.argv[2] ?? 20);
const EXPECTED = ["C007 142.50", "C019 310.20", "C033 100.50", "C041 160.00", "C052 489.90"];
const env = { ...process.env, DEMO_MODEL: process.env.DEMO_MODEL ?? "faux", NO_COLOR: "1" };

const charges = () => (existsSync("charges.log") ? readFileSync("charges.log", "utf8").trim().split("\n").filter(Boolean) : []);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Where to kill, per run: after N charges, after a delay, or both in sequence.
function plan(i) {
  const plans = [
    [{ afterCharges: 1 }],
    [{ afterCharges: 2 }],
    [{ afterCharges: 3 }],
    [{ afterCharges: 4 }],
    [{ afterMs: 300 + Math.random() * 1500 }], // during boot or the DuckDB stage
    [{ afterMs: 2000 + Math.random() * 6000 }], // anywhere in the script
    [{ afterCharges: 1 }, { afterCharges: 3 }], // two crashes in one run
    [{ afterCharges: 2, extraMs: Math.random() * 700 }], // inside charge #3's latency
  ];
  return plans[i % plans.length];
}

function start() {
  const child = spawn(process.execPath, ["src/demo.mjs"], { env, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const exited = new Promise((r) => child.on("exit", (code, signal) => r({ code, signal })));
  return { child, exited, output: () => out };
}

const results = [];
for (let i = 0; i < RUNS; i++) {
  rmSync("session.sqlite", { force: true });
  rmSync("session.sqlite-wal", { force: true });
  rmSync("session.sqlite-shm", { force: true });
  rmSync("charges.log", { force: true });
  const kills = plan(i);
  const log = [];
  let output = "";
  for (const kill of kills) {
    const run = start();
    const t0 = Date.now();
    let done = false;
    run.exited.then(() => (done = true));
    while (!done) {
      const due = kill.afterCharges !== undefined ? charges().length >= kill.afterCharges : Date.now() - t0 >= kill.afterMs;
      if (due) break;
      await sleep(20);
    }
    if (!done && kill.extraMs) await sleep(kill.extraMs);
    if (!done) {
      run.child.kill("SIGKILL");
      log.push(`kill@${charges().length}c/${Date.now() - t0}ms`);
    } else log.push("finished-before-kill");
    await run.exited;
    output += run.output();
  }
  const t0 = Date.now();
  const final = start();
  const end = await final.exited;
  const out = final.output();
  output += out;
  const lines = charges();
  const got = lines.map((l) => l.split(" ").slice(1).join(" ")).sort();
  const ids = new Set(lines.map((l) => l.split(" ")[0]));
  const timing = out.match(/boot ([\d.]+)s · script ([\d.]+)s/);
  const ok =
    end.code === 0 &&
    JSON.stringify(got) === JSON.stringify(EXPECTED) &&
    ids.size === 5 &&
    !/DIVERGED/.test(output) &&
    /Charged 5 customers/.test(out);
  results.push({ ok, kills: log.join(" "), charges: lines.length, resumeMs: Date.now() - t0, boot: timing?.[1], script: timing?.[2] });
  console.log(`${String(i + 1).padStart(2)} ${ok ? "PASS" : "FAIL"} ${log.join(" ").padEnd(36)} charges=${lines.length} resume=${((Date.now() - t0) / 1000).toFixed(1)}s boot=${timing?.[1]}s script=${timing?.[2]}s`);
  if (!ok) console.log(output.split("\n").map((l) => `    ${l}`).join("\n"));
}
const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${RUNS} passed`);
process.exit(passed === RUNS ? 0 : 1);
