// Renders a take to MP4 frame by frame: retime idle stretches, write due chunks into xterm.js, screenshot, pipe to ffmpeg.
// Usage: node render.mjs take1 [out.mp4]   (CUES_ONLY=1 skips the video)
import { readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import xh from "@xterm/headless";
import puppeteer from "puppeteer-core";

const here = path.dirname(fileURLToPath(import.meta.url));
const FPS = 30;
const take = process.argv[2] ?? "take1";
const outPath = path.join(here, process.argv[3] ?? "pi-linux-demo.mp4");
const lines = readFileSync(path.join(here, "takes", `${take}.cast`), "utf8").trim().split("\n");
const header = JSON.parse(lines[0]);
const marks = JSON.parse(readFileSync(path.join(here, "takes", `${take}.marks.json`), "utf8"));
const raw = lines.slice(1).map((l) => JSON.parse(l)).filter((e) => e[0] <= marks.end);

// Merge chunks so no event ends inside a synchronized-output block (?2026h ... ?2026l).
const events = [];
let open = false;
for (const [t, , d] of raw) {
  if (open) events.at(-1)[1] += d;
  else events.push([t, d]);
  const h = d.lastIndexOf("\x1b[?2026h"), l = d.lastIndexOf("\x1b[?2026l");
  if (h >= 0 || l >= 0) open = h > l;
}

// Replay headlessly. An event is a change when the screen text differs, ignoring the
// spinner, the elapsed counter and the token/cost footer.
const term = new xh.Terminal({ cols: header.width, rows: header.height, allowProposedApi: true, scrollback: 0 });
const write = (d) => new Promise((r) => term.write(d, r));
const screen = () => {
  const b = term.buffer.active, out = [];
  for (let y = 0; y < header.height; y++) out.push(b.getLine(b.viewportY + y)?.translateToString(true) ?? "");
  return out;
};
const keyOf = (s) => s.slice(0, -2).join("\n").replace(/[\u2800-\u28ff]/g, "").replace(/Elapsed [\d.]+s/g, "Elapsed");
const screens = [];
const changed = [];
let prevKey = "";
for (const [, d] of events) {
  await write(d);
  const s = screen(), k = keyOf(s);
  screens.push(s.join("\n"));
  changed.push(k !== prevKey);
  prevKey = k;
}
const changes = changed.flatMap((c, i) => (c ? [i] : []));
const firstIdx = (pred, from = 0) => {
  const i = screens.findIndex((s, k) => k >= from && pred(s));
  if (i < 0) throw new Error(`not found: ${pred}`);
  return i;
};

// Reading holds: when a predicate first holds, hold the first settled change at or after it.
const idx = {};
idx.powershell_error = firstIdx((s) => s.includes("FullyQualifiedErrorId"));
idx.pi_start = firstIdx((s) => s.includes("v1.5.0"));
idx.prompt_submitted = events.findIndex(([t]) => t >= marks.prompt_submitted);
idx.first_bash = firstIdx((s) => s.includes("$ make test"), idx.prompt_submitted);
idx.test_fail = firstIdx((s) => /1 passed, 1 failed/.test(s), idx.prompt_submitted);
idx.edit = firstIdx((s) => s.includes("edit src/slug.py"), idx.test_fail);
idx.test_pass = firstIdx((s) => /2 passed, 0 failed/.test(s), idx.edit);
idx.answer = firstIdx((s) => /2 passed, 0 failed *\n(?: *\n)* *Took [\d.]+s *\n(?: *\n)* [A-Za-z]/.test(s), idx.test_pass);
idx.uname = firstIdx((s) => s.includes("aarch64 GNU/Linux"), idx.answer);

const holds = new Map();
function holdAt(i, sec) {
  const j = changes.findIndex((c, k) => c >= i && (k + 1 >= changes.length || events[changes[k + 1]][0] - events[c][0] >= 0.3));
  holds.set(changes[j], sec);
}
holdAt(idx.powershell_error, 2.2);
holdAt(idx.prompt_submitted, 1.2);
holdAt(idx.test_fail, 2.6);
holdAt(idx.edit, 2.5);
holdAt(idx.test_pass, 2.6);
holdAt(idx.answer, 3.0);

// Video time per change, then events in between scaled linearly.
const vt = new Array(events.length);
for (let i = 0; i < changes[0]; i++) vt[i] = events[i][0] - events[0][0];
let v = changes[0] > 0 ? vt[changes[0] - 1] : 0;
for (let k = 0; k < changes.length; k++) {
  const a = changes[k], b = changes[k + 1] ?? events.length;
  const ra = events[a][0];
  const gap = b < events.length ? events[b][0] - ra : 0;
  const vgap = holds.get(a) ?? (gap > 1.2 ? 0.7 : gap);
  for (let i = a; i < b; i++) vt[i] = v + (gap > 0 ? ((events[i][0] - ra) / gap) * vgap : 0);
  v += vgap;
}
const lastChange = changes.at(-1);
const duration = vt[lastChange] + 3.5;
const timed = events.map(([, d], i) => [vt[i], d]);
console.log(`real ${marks.end.toFixed(1)}s -> video ${duration.toFixed(1)}s`);

const sec = (i) => +vt[i].toFixed(2);
const cues = { start: 0 };
for (const k of ["powershell_error", "pi_start", "prompt_submitted", "first_bash", "test_fail", "edit", "test_pass", "answer"]) cues[k] = sec(idx[k]);
cues.uname = sec(idx.uname);
cues.video_end = +duration.toFixed(2);
writeFileSync(path.join(here, "demo-cues.json"), JSON.stringify(cues, null, 2) + "\n");
writeFileSync(path.join(here, "takes", `${take}.retimed.json`), JSON.stringify(timed.map(([t, d]) => [+t.toFixed(3), d.slice(0, 80)])));
console.log(cues);
if (process.env.CUES_ONLY) process.exit(0);

const browser = await puppeteer.launch({
  executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true,
  args: ["--force-device-scale-factor=1", "--hide-scrollbars", "--font-render-hinting=none"],
  defaultViewport: { width: 1920, height: 1080, deviceScaleFactor: 1 },
});
const page = await browser.newPage();
await page.goto(pathToFileURL(path.join(here, "player.html")).href);
await page.evaluate(() => window.ready);

const ff = spawn("ffmpeg", ["-y", "-f", "image2pipe", "-framerate", String(FPS), "-i", "-",
  "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-pix_fmt", "yuv420p", "-r", String(FPS),
  "-movflags", "+faststart", outPath], { stdio: ["pipe", "inherit", "inherit"] });
const put = (buf) => new Promise((r) => (ff.stdin.write(buf) ? r() : ff.stdin.once("drain", r)));

const frames = Math.round(duration * FPS);
let next = 0, shot = null;
for (let f = 0; f < frames; f++) {
  const ft = f / FPS;
  let batch = "";
  while (next < timed.length && timed[next][0] <= ft + 1e-6) batch += timed[next++][1];
  if (batch) await page.evaluate((d) => window.writeChunk(d), batch);
  if (batch || !shot) shot = await page.screenshot({ type: "png" });
  await put(shot);
  if (f % 150 === 0) console.log(`frame ${f}/${frames}`);
}
ff.stdin.end();
await new Promise((r) => ff.on("close", r));
await browser.close();
console.log(`wrote ${outPath}`);
