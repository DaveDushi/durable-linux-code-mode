# pi-linux

A [pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) extension that runs pi's `bash` tool in a small Linux machine inside pi. On Windows the agent gets real bash, `make`, coreutils, Python, Node, git, jq and DuckDB. You don't need WSL, Docker or admin rights, and the agent doesn't have to fight PowerShell.

The Linux machine is an [unkernel](https://github.com/pithings/unkernel) Alpine guest (aarch64) running in WebAssembly in the pi process. pi boots it the first time the agent runs a command and stops it when pi exits.

```sh
git clone https://github.com/DaveDushi/durable-linux-code-mode
cd durable-linux-code-mode/pi-linux
npm install --legacy-peer-deps
pi install .            # or try it once: pi -e .
```

The first command builds the Linux image. That takes about 2.5 minutes, needs network and happens once. The image is cached in `~/.pi/agent/cache/pi-linux/`. Run `/linux` in pi to build it ahead of time and see the VM's status.

## How it works

- The extension registers pi's own `bash` tool with different operations, so the UI, output truncation and timeouts are pi's. Commands run as `bash -c` in the guest. `!command` from the prompt runs there too.
- The directory pi starts in is shared with the guest at `/work`, read and write. pi's `read`, `edit` and `write` tools change the same files that bash sees.
- Every file under `/work` shows as executable on Windows (NTFS has no executable bit), the same as WSL does with `/mnt/c`. Without this, `./build.sh` would fail with "Permission denied".
- Everything outside `/work` lives in RAM and is gone when pi exits. The base image never changes.
- Only pi's `PI_*` session variables reach the guest. Your Windows environment stays out.

## Options

| Flag | Default | |
|---|---|---|
| `--linux-net` | off | Give the guest network access, for `pip install`, `apk add` or `git clone`. |
| `--linux-mem` | 1024 | Guest memory in MiB. |

`PI_LINUX_HOME` moves the image cache.

## Installed in the image

bash, coreutils, findutils, grep, sed, gawk, diffutils, patch, file, tree, git, make, python3, pip, nodejs, npm, jq, sqlite, zip, unzip, xz and duckdb.
