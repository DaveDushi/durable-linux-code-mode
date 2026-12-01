// Reads one JSON object per line on stdin ({"customer": ..., "amount": ...}) and charges
// each through the host: `host charge_card <json>`. The guest has no network, so the
// host is the only way out. Prints the host's receipt (one JSON line) per charge.
use std::io::{self, BufRead, Write};
use std::process::{exit, Command};

fn main() {
    let stdin = io::stdin();
    let mut out = io::stdout().lock();
    for line in stdin.lock().lines() {
        let line = line.expect("read stdin");
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let res = Command::new("host")
            .arg("charge_card")
            .arg(line)
            .output()
            .expect("run host");
        if !res.status.success() {
            eprintln!("charger: host charge_card failed: {}", String::from_utf8_lossy(&res.stderr));
            exit(1);
        }
        out.write_all(&res.stdout).unwrap();
        out.flush().unwrap();
    }
}
