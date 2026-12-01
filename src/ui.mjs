// Terminal output for the demo. Live work is bright; anything answered from the journal is dim.
const color = process.env.NO_COLOR === undefined;
const esc = (code) => (s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const dim = esc("2");
const bold = esc("1");
const cyan = esc("36");
const yellow = esc("1;33");
const red = esc("1;31");
const green = esc("1;32");
const magenta = esc("35");

const out = (s = "") => process.stdout.write(`${s}\n`);
const money = (n) => `$${Number(n).toFixed(2)}`;

export function banner(text) {
  out(magenta(`◆ ${text}`));
}

export function user(text) {
  out(`${bold("you")}  ${text}`);
}

export function linuxStart(script, { rerun, journaled }) {
  out();
  if (rerun) {
    out(magenta(`↻ linux: fresh VM, same image, same script; replaying ${journaled} journaled host call(s)`));
  } else {
    out(`${bold("agent")} ${cyan("linux")} ${dim("(durable call)")}`);
  }
  const paint = rerun ? dim : cyan;
  for (const line of script.trimEnd().split("\n")) out(paint(`  │ ${line}`));
}

export function hostCall(n, tool, args, result, { replayed }) {
  const receipt = result.structuredOutput;
  const what = tool === "charge_card" ? `${args.customer} ${money(args.amount)}` : JSON.stringify(args);
  if (replayed) out(dim(`  ↺ from journal  #${n} ${tool} ${what} → ${receipt?.charge_id ?? "ok"}`));
  else if (tool === "charge_card" && !result.isError) out(yellow(`  💳 #${n} CHARGED ${what}  ${receipt.charge_id}`));
  else out(`  → #${n} ${tool} ${what}${result.isError ? red(" failed") : ""}`);
}

export function chargeSkipped(id, customer, amount) {
  out(green(`  ✓ ${customer} ${money(amount)} was already charged (${id}); not charging again`));
}

export function divergence(why) {
  out(red(`  ✗ REPLAY DIVERGED: ${why}`));
}

export function linuxDone(exitCode, { bootMs, runMs, calls }) {
  out(dim(`  └ exit ${exitCode} · boot ${(bootMs / 1000).toFixed(1)}s · script ${(runMs / 1000).toFixed(1)}s · ${calls} host calls`));
}

export function answer(text) {
  out();
  out(`${bold("agent")} ${text.trim()}`);
}

export function note(text) {
  out(dim(text));
}

export function line(text) {
  out(text);
}
