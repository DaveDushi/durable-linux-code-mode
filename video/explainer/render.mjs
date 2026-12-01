// Renders index.html frame by frame with Chrome and pipes the PNGs into ffmpeg.
//   node render.mjs                 -> durable-linux-explainer.mp4
//   node render.mjs --stills 2,8,14 -> stills/t-<s>.png at those times
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import puppeteer from "puppeteer-core";

const here = dirname(fileURLToPath(import.meta.url));
const FPS = 30;
const W = 1920;
const H = 1080;
const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ["--hide-scrollbars", "--force-color-profile=srgb", "--font-render-hinting=none"],
});
const page = await browser.newPage();
await page.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
await page.goto(pathToFileURL(join(here, "index.html")).href, { waitUntil: "load" });
await page.evaluate(() => document.fonts.ready);

const shot = async (t) => {
  await page.evaluate((t) => window.render(t), t);
  return page.screenshot({ type: "png", clip: { x: 0, y: 0, width: W, height: H }, optimizeForSpeed: true });
};

const stillsArg = process.argv.indexOf("--stills");
if (stillsArg !== -1) {
  const dir = join(here, "stills");
  mkdirSync(dir, { recursive: true });
  for (const s of process.argv[stillsArg + 1].split(",")) {
    const name = process.argv[stillsArg + 2] ? `${process.argv[stillsArg + 2]}-${s}` : `t-${s}`;
    writeFileSync(join(dir, `${name}.png`), await shot(Number(s)));
  }
  await browser.close();
  process.exit(0);
}

const duration = await page.evaluate(() => window.DURATION);
const frames = Math.round(duration * FPS);
const out = join(here, "durable-linux-explainer.mp4");
const ff = spawn("ffmpeg", [
  "-y", "-loglevel", "error",
  "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "png", "-i", "-",
  "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-pix_fmt", "yuv420p",
  "-r", String(FPS), "-movflags", "+faststart", out,
], { stdio: ["pipe", "inherit", "inherit"] });
const done = new Promise((resolve, reject) => ff.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exit ${code}`)))));

for (let f = 0; f < frames; f++) {
  const png = await shot(f / FPS);
  if (!ff.stdin.write(png)) await new Promise((r) => ff.stdin.once("drain", r));
  if (f % 60 === 0) process.stdout.write(`frame ${f}/${frames}\n`);
}
ff.stdin.end();
await done;
await browser.close();
console.log(`wrote ${out} (${frames} frames)`);
