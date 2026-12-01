# Durable Linux code mode

Pi Durable's code mode runs the agent's JavaScript in QuickJS and survives a crash by replaying a journal. This demo keeps that model and swaps the sandbox for a whole Linux machine: an [unkernel](https://github.com/pithings/unkernel) Alpine guest running in WebAssembly inside the Node process. One durable `linux` call chains DuckDB, Python, a compiled Rust binary and jq. You can `kill -9` the process in the middle and start it again, and every charge still happens exactly once.

`linux` is a [Pi Durable](https://www.npmjs.com/package/@earendil-works/pi-durable) extension (`defineExtension` + `defineTool`, `replay: "safe"`). `src/demo.mjs` is a small Node app that installs it next to a `charge_card` tool and runs one agent session on SQLite. It is not packaged as a plugin for the `pi` CLI.

Videos: [the real run](video/demo/durable-linux-demo-music.mp4) (a real model, a real `kill -9`, then the resume) and [an explainer](video/explainer/durable-linux-explainer-music.mp4).

```sh
./run-demo.sh                    # real model: ANTHROPIC_API_KEY, OPENROUTER_API_KEY, OPENAI_API_KEY, or pi's ChatGPT login
DEMO_MODEL=faux ./run-demo.sh    # scripted agent: no key, the same take every time
node scripts/stress.mjs 20       # 20 runs, each killed at a different point, then resumed
```

With no API key set, the demo uses the ChatGPT login in pi's `~/.pi/agent/auth.json` (`openai-codex/gpt-6-sol`). Refreshed tokens are written back to that file, the same way pi does it.

The first run builds `image/base.img` (Alpine plus python3, jq and DuckDB; needs network, about 2 minutes) and the Rust binary (needs the `aarch64-unknown-linux-musl` target: `rustup target add aarch64-unknown-linux-musl`). Later runs reuse both. Needs Node 24.

## pi-linux: the same Linux machine for the pi CLI

[`pi-linux/`](pi-linux/) is a separate extension for the `pi` coding agent. It runs pi's `bash` tool in this Linux machine, with your project shared at `/work`. On Windows that gives the agent real bash, `make`, Python, Node and git without WSL, Docker or PowerShell. It doesn't add the durability above, because the pi CLI doesn't journal tool calls. Videos: [a real run on Windows](video/pi-linux/pi-linux-demo-music.mp4) and [an explainer](video/pi-linux-explainer/pi-linux-explainer-music.mp4).

## How it works

1. The model writes one shell script and calls `linux`, a pi-durable tool marked `replay: "safe"`.
2. The tool boots a fresh guest from a fixed image with an in-memory overlay. The guest has no network. Fixtures and the `charger` binary come from the host over 9p.
3. The only way out of the guest is `host <tool> <json>`. Each call becomes a nested pi tool call keyed by its sequence number (`h1`, `h2`, ...), and the tool journals what was asked, in order, in `session.sqlite`.
4. After a crash, pi-durable reruns the call. The guest boots from the same bytes and runs the same script. Finished host calls come back from storage instead of running again. A call that was in flight reruns, and `charge_card` is idempotent by its own task ID.
5. If the rerun asks the host for anything different from the journal, the call stops with a divergence error instead of guessing.

```
            model ──▶ linux tool (pi-durable, replay: "safe") ◀──────▶ session.sqlite
                         │ boots a fresh guest per run                 journal: host calls in order
                         ▼                                             nested results, keyed h1..hN
 ┌───────────── unkernel guest: Alpine aarch64 in wasm ──────────────┐
 │ base.img (read-only) + RAM overlay, no network                    │
 │                                                                    │
 │ duckdb (join) → python3 (rule) → charger (Rust, 9p) → jq (summary) │
 │                                    │ host charge_card '{...}'      │
 └────────────────────────────────────┼───────────────────────────────┘
                                      ▼ vsock
            api.executeTool("charge_card", args, { key: "hN" }) ──▶ charges.log
```

## Files

- `src/linux.mjs` is the durable tool, the journal and the divergence check.
- `src/sandbox.mjs` boots the guest.
- `src/charge.mjs` is `charge_card`, the side effect.
- `src/demo.mjs` opens the session, submits the prompt (or resumes it) and prints the answer. `src/ui.mjs` draws it: replayed calls dim, live calls bright.
- `src/model.mjs` picks the model. `DEMO_MODEL=provider/modelId` overrides it, and `faux` is the scripted agent. `src/pi-auth.mjs` reads pi's login.
- `charger/` is the Rust binary: `aarch64-unknown-linux-musl`, static, single-threaded, no dependencies.
- `scripts/build-image.mjs`, `scripts/make-fixtures.mjs` and `scripts/stress.mjs` build the image, write the fixtures and run the kill test.
- `video/` makes the videos. `video/demo/record.mjs` records a real take as an asciicast and `render.mjs` renders it through xterm.js and headless Chrome. `video/explainer/` is an HTML animation rendered frame by frame. `video/music/score.py` synthesizes the soundtrack from a cue list.

## Determinism

The guest is a pure function of the image, the script and the journal only if the programs in it behave. The tool pins what it can. `SOURCE_DATE_EPOCH` is memoized on the first run, `PYTHONHASHSEED=0`, `TZ=UTC`, and the guest runs on one CPU. unkernel has no hook for the guest's wall clock or its entropy pool, so a script that puts `date` or `/dev/urandom` into a host call will diverge on replay. The check catches that and fails loudly. It doesn't double-charge.

## Results

20 of 20 kill-and-resume runs ended with exactly 5 charges and no divergence. The kills landed after charges 1 to 4, at random times including during boot, inside a payment call and twice in one run. The guest boots in about 1 s. Journaled host calls replay in milliseconds, but a resume reruns the script's deterministic prefix, which is about 3 s here. Peak RSS is about 250 MiB with a 1 GiB guest.
