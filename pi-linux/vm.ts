// The Linux machine behind pi's bash tool: an unkernel Alpine guest (aarch64, in WebAssembly)
// inside the pi process. One guest per session, booted on first use. The project directory
// is mounted read-write at /work; everything else lives in a RAM overlay and is gone when
// pi exits.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import {
	bundledBoot,
	createImageFromKwsparse,
	createKernel,
	directBackend,
	fetchDistro,
	type Fs,
	nodeFs,
	openDisk,
} from "unkernel";

export const WORK = "/work";
export const PACKAGES = [
	"bash", "coreutils", "findutils", "grep", "sed", "gawk", "diffutils", "patch", "file", "tree",
	"git", "make", "python3", "py3-pip", "nodejs", "npm", "jq", "sqlite", "zip", "unzip", "xz",
];
// Alpine stable does not package DuckDB yet; edge/community does.
const EDGE = "https://dl-cdn.alpinelinux.org/alpine/edge/community";

const DIR = process.env.PI_LINUX_HOME ?? join(homedir(), ".pi", "agent", "cache", "pi-linux");
const IMAGE = join(DIR, "base.img");

type Log = (line: string) => void;
type Vm = Awaited<ReturnType<typeof createKernel>>;

let kernel: Promise<WebAssembly.Module> | undefined;
let building: Promise<void> | undefined;

function loadKernel() {
	const wasm = createRequire(import.meta.url).resolve("unkernel/unkernel.wasm");
	kernel ??= WebAssembly.compile(readFileSync(wasm));
	return kernel;
}

export const imageReady = () => existsSync(IMAGE);

/** Builds the base image once (about 2 minutes, needs network). Later boots reuse it. */
export function buildImage(log: Log): Promise<void> {
	if (imageReady()) return Promise.resolve();
	building ??= build(log).finally(() => {
		building = undefined;
	});
	return building;
}

async function build(log: Log) {
	mkdirSync(DIR, { recursive: true });
	const tmp = `${IMAGE}.building`;
	rmSync(tmp, { force: true });
	const module = await loadKernel();
	await createImageFromKwsparse(tmp, bundledBoot(module).datadisk);
	const vm = await createKernel({
		kernel: module,
		distro: await fetchDistro("alpine"),
		disks: [await openDisk(tmp)],
		net: directBackend(),
		log: () => {},
	});
	const sh = async (script: string) => {
		log(`$ ${script}`);
		const r = await vm.exec("sh", ["-c", script], { user: "root" });
		if (r.exitCode !== 0) throw new Error(`image build failed: ${script}\n${r.stdout}${r.stderr}`);
	};
	await sh(`grep -q /community /etc/apk/repositories || sed -n 's#/main$#/community#p' /etc/apk/repositories >> /etc/apk/repositories`);
	await sh(`apk add --no-progress ${PACKAGES.join(" ")}`);
	await sh(`apk add --no-progress -X ${EDGE} duckdb`);
	await sh("sync");
	await vm.sync();
	await vm.stop();
	renameSync(tmp, IMAGE);
}

// NTFS has no executable bit, so on Windows every file under /work reads as executable,
// as WSL does for /mnt/c. Otherwise `./build.sh` fails with "Permission denied".
function projectFs(dir: string): Fs {
	const fs = nodeFs(dir);
	if (process.platform !== "win32") return fs;
	return new Proxy(fs, {
		get(target, prop) {
			const value = Reflect.get(target, prop, target);
			if (prop !== "getattr") return typeof value === "function" ? value.bind(target) : value;
			return async (path: string) => {
				const attr = await target.getattr(path);
				return attr.type === "file" ? { ...attr, mode: (attr.mode ?? 0o644) | 0o111 } : attr;
			};
		},
	});
}

export interface BootOptions {
	cwd: string;
	net: boolean;
	memoryMiB: number;
}

/** Boots a guest from the base image with a fresh RAM overlay and the project at /work. */
export async function boot({ cwd, net, memoryMiB }: BootOptions): Promise<Vm> {
	return createKernel({
		kernel: await loadKernel(),
		distro: await fetchDistro("alpine"),
		disks: [await openDisk(IMAGE, { snapshot: true })],
		memoryMiB,
		mounts: { [WORK]: { fs: projectFs(cwd) } },
		...(net ? { net: directBackend() } : {}),
		log: () => {},
	});
}
