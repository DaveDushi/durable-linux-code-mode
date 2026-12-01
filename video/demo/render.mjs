// Renders run.cast to MP4 frame by frame: retime the gaps, write due chunks into xterm.js, screenshot, pipe to ffmpeg.
import { readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import puppeteer from "puppeteer-core";

const here = path.dirname(fileURLToPath(import.meta.url));
const FPS = 30;
const castPath = path.join(here, process.argv[2] ?? "run.cast");
const outPath = path.join(here, process.argv[3] ?? "durable-linux-demo.mp4");

const events = readFileSync(castPath, "utf8").trim().split("\n").slice(1).map((l) => JSON.parse(l));
const has = (i, s) => i >= 0 && i < events.length && events[i][2].includes(s);

// Hold after event i (seconds), keyed by what that event or the next one prints.
// Model and VM-boot waits shrink to ~0.7 s; reading holds stay.
const ESC = "\x1b";
const CLEAR = `${ESC}[H${ESC}[2J`;
const isCall = (i) => has(i, `linux${ESC}[0m ${ESC}[2m(durable call)`);
function holdAfter(i, realGap) {
  if (has(i, "runs JS in QuickJS")) return 3.0;                 // opener card
  if (has(i, "orders.csv and customers.json")) return 2.5;     // read the prompt
  if (has(i + 1, "💳 #1 CHARGED")) return 5.5;                  // read the charging script while the VM boots
  if (isCall(i) && !has(i + 1, "└ exit")) return 0;            // call header, then its script body
  if (has(i + 1, "└ exit") && !has(i, "CHARGED")) return 2.6;  // read an exploratory call
  if (has(i, "kill -9")) return 2.5;                           // let the kill land
  if (has(i + 1, "from journal  #1")) return 2.5;              // replayed script, VM boot
  if (has(i, "from journal  #1")) return 0.25;
  if (has(i, "from journal  #2")) return 0.6;
  if (has(i, "peak RSS")) return 4.5;                          // read the summary
  if (has(i + 1, "peak RSS")) return 0;
  if (has(i, "5 charges.log")) return 2.5;                     // hold on wc -l
  if (has(i, "wc -l charges.log")) return 0.35;
  return realGap > 1.2 ? 0.7 : realGap;
}

const timed = [];
let t = 0;
for (let i = 0; i < events.length; i++) {
  if (i > 0) t += holdAfter(i - 1, events[i][0] - events[i - 1][0]);
  timed.push([t, events[i][2]]);
}
// End on the closing card: drop the final clear and hold the card.
let last = timed.length - 1;
if (timed[last][1].startsWith(CLEAR)) timed.pop();
const duration = timed[timed.length - 1][0] + 4.5;
writeFileSync(path.join(here, "retimed.json"), JSON.stringify(timed.map(([t, d]) => [+t.toFixed(3), d.slice(0, 60)]), null, 1));
console.log(`real ${events.at(-1)[0].toFixed(1)}s -> video ${duration.toFixed(1)}s`);

// Cue times in the final video, for the music edit.
const sec = (i) => +timed[i][0].toFixed(2);
const find = (pred) => {
  const i = timed.findIndex(([, d], k) => pred(d, k));
  if (i < 0) throw new Error(`cue not found: ${pred}`);
  return sec(i);
};
const calls = events.map((_, i) => i).filter(isCall);
const firstCharge = events.findIndex((e) => e[2].includes("💳 #1 CHARGED"));
const agentText = `\r\n${ESC}[1magent${ESC}[0m `;
const cues = {
  opener_start: find((d) => d.includes("runs JS in QuickJS")),
  prompt_shown: find((d) => d.includes("orders.csv and customers.json")),
  first_linux_call: sec(calls[0]),
  charging_call_start: sec(calls.filter((i) => i < firstCharge).at(-1)),
  charge_1: find((d) => d.includes("💳 #1 CHARGED")),
  charge_2: find((d) => d.includes("💳 #2 CHARGED")),
  kill: find((d) => d.includes("kill -9")),
  restart_banner: find((d) => d.includes("process restarted")),
  replay_1: find((d) => d.includes("from journal  #1")),
  replay_2: find((d) => d.includes("from journal  #2")),
  charge_3: find((d) => d.includes("💳 #3 CHARGED")),
  charge_4: find((d) => d.includes("💳 #4 CHARGED")),
  charge_5: find((d) => d.includes("💳 #5 CHARGED")),
  summary: find((d) => d.startsWith(agentText) && !d.startsWith(`${agentText}${ESC}[36mlinux`)),
  wc_l: find((d) => d.includes("wc -l charges.log")),
  end_card_start: find((d, k) => k > firstCharge && d.startsWith(CLEAR)),
  video_end: +duration.toFixed(2),
};
writeFileSync(path.join(here, "cues.json"), JSON.stringify(cues, null, 2) + "\n");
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
const write = (buf) => new Promise((r) => (ff.stdin.write(buf) ? r() : ff.stdin.once("drain", r)));

const frames = Math.round(duration * FPS);
let next = 0, shot = null;
for (let f = 0; f < frames; f++) {
  const ft = f / FPS;
  let changed = false;
  while (next < timed.length && timed[next][0] <= ft + 1e-6) {
    await page.evaluate((d) => window.writeChunk(d), timed[next][1]);
    next++; changed = true;
  }
  if (changed || !shot) shot = await page.screenshot({ type: "png" });
  await write(shot);
  if (f % 150 === 0) console.log(`frame ${f}/${frames}`);
}
ff.stdin.end();
await new Promise((r) => ff.on("close", r));
await browser.close();
console.log(`wrote ${outPath}`);
