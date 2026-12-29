#!/usr/bin/env bash
# Diagnostic binaries are built outside the package target, without the
# updater key. No instrumentation, flags, or fixtures flow into an AppImage.
set -euo pipefail
[[ "${RUNNER_ENVIRONMENT:-}" == github-hosted && -n "${RUNNER_TEMP:-}" ]]
report=$PWD/target/race-evidence
mkdir -p "$report"
work=$(mktemp -d "$RUNNER_TEMP/desktop-race.XXXXXX")
export CARGO_TARGET_DIR="$work/build" CARGO_INCREMENTAL=0
export BING_WALLPAPER_TEST_PROFILE="$work/profile"
export CARGO_PROFILE_TEST_DEBUG=1 CARGO_NET_GIT_FETCH_WITH_CLI=true
target=x86_64-unknown-linux-gnu
rustup toolchain install nightly --profile minimal --component rust-src
{
  git rev-parse HEAD
  uname -smr
  rustc +nightly -Vv
  cargo +nightly --version
  # Some hosted kernels restrict this diagnostic to root. Never change the
  # host configuration. The positive control below checks TSan itself.
  if bits=$(cat /proc/sys/vm/mmap_rnd_bits 2>/dev/null); then
    printf 'mmap_rnd_bits=%s\n' "$bits"
  else
    echo 'mmap_rnd_bits=unavailable'
  fi
  sha256sum desktop/ext/wallpaper-native/Cargo.lock
} | tee "$report/toolchain.log"

# Isolated positive control. A missed race in this sample invalidates the run.
# No application code imports it and it never touches an application file.
cat >"$work/control.rs" <<'RS'
use std::{ptr, sync::Barrier, thread};
static mut COUNTER: usize = 0;
fn main() {
    let start = Barrier::new(2);
    thread::scope(|s| {
        for i in 0..2 {
            let start = &start;
            s.spawn(move || {
                start.wait();
                unsafe { ptr::write_volatile(&raw mut COUNTER, i+1); }
            });
        }
    });
}
RS
# The external runtime cannot infer the GitHub runner's versioned symbolizer.
# Record both sides of a lock cycle with source locations, including the first
# acquisition. Do not filter races or disable the deadlock detector.
symbolizer=$(command -v llvm-symbolizer || command -v llvm-symbolizer-18 || command -v addr2line)
export TSAN_OPTIONS="halt_on_error=1:exitcode=66:second_deadlock_stack=1:allow_addr2line=1:external_symbolizer_path=$symbolizer"
export RUSTFLAGS='-Zsanitizer=thread -Cforce-frame-pointers=yes'
# LLVM 23 does not track fcntl(F_DUPFD_CLOEXEC) on mio's duplicate
# epoll descriptor. Use the runtime containing llvm/llvm-project#221064.
# Pin the Ubuntu Noble deb from the signed LLVM index, extract it without
# installing anything, and check both its digest and the interceptor.
deb=libclang-rt-24-dev_24~++20261219082410+f11cb31a3155-1~exp1~20261219202423.2003_amd64.deb
digest=6ff0e3b4c522f60848688ba6f20ee0e3bbad8938203a04d165afe97bc75f3141
curl --fail --show-error --silent --retry 4 --max-time 90 \
  "https://apt.llvm.org/noble/pool/main/l/llvm-toolchain-snapshot/$deb" -o "$work/$deb"
printf '%s  %s\n' "$digest" "$work/$deb" | sha256sum --check
dpkg-deb --extract "$work/$deb" "$work/llvm"
rt="$work/llvm/usr/lib/llvm-24/lib/clang/24/lib/linux/libclang_rt.tsan-x86_64.a"
nm --defined-only --extern-only "$rt" >"$work/symbols" 2>"$work/nm.log"
{
  sha256sum "$work/$deb" "$rt"
  grep -E ' __+interceptor_fcntl(64)?$' "$work/symbols"
} | tee -a "$report/toolchain.log"

# A negative control uses only Tokio and a loopback socket. Compare the
# bundled runtime in diagnostic mode. Never allow a warning from the
# selected runtime or any warning from the actual library to pass.
mkdir "$work/io"
cp desktop/ext/wallpaper-native/Cargo.lock "$work/io/Cargo.lock"
python3 - "$work/io" <<'PY'
import sys, tomllib
from pathlib import Path
path = Path(sys.argv[1])
packages = tomllib.loads((path / 'Cargo.lock').read_text())['package']
def locked(name):
    version, = [p['version'] for p in packages if p['name'] == name]
    return version
(path / 'Cargo.toml').write_text(f"""[workspace]
[package]
name = "io-control"
version = "0.0.0"
edition = "2024"
publish = false

[dependencies]
tokio = {{ version = "={locked('tokio')}", features = ["net", "rt-multi-thread", "time"] }}
mio = "={locked('mio')}"

[[bin]]
name = "io-control"
path = "io.rs"
""")
PY
cat >"$work/io/io.rs" <<'RS'
fn main() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2).enable_all().build().unwrap();
    runtime.block_on(async {
        for _ in 0..32 {
            let client = tokio::time::timeout(
                std::time::Duration::from_secs(5),
                tokio::net::TcpStream::connect(listener.local_addr().unwrap()),
            ).await.unwrap().unwrap();
            let (_, peer) = listener.accept().unwrap();
            assert_eq!(peer, client.local_addr().unwrap());
        }
    });
    println!("32 loopback connections passed");
}
RS
io=(+nightly build -Zbuild-std --target "$target" --manifest-path "$work/io/Cargo.toml")
if [[ ${BWL_COMPARE_TSAN:-false} == true ]]; then
  cargo "${io[@]}" 2>&1 | tee "$report/bundled-build.log"
  status=0
  "$CARGO_TARGET_DIR/$target/debug/io-control" >"$report/bundled-io.log" 2>&1 || status=$?
  printf 'bundled io control exit=%s\n' "$status" | tee -a "$report/toolchain.log"
  if [[ $status == 66 ]]; then
    grep -F 'ThreadSanitizer: data race' "$report/bundled-io.log"
    grep -Fq 'ScheduledIo' "$report/bundled-io.log"
    grep -Fq 'RegistrationSet' "$report/bundled-io.log"
  else
    [[ $status == 0 ]]
    grep -Fx '32 loopback connections passed' "$report/bundled-io.log"
  fi
fi
# Keep rustc instrumentation, including std. Replace only compiler-rt.
export RUSTFLAGS="$RUSTFLAGS -Zexternal-clangrt -Clink-arg=-Wl,--whole-archive,$rt,--no-whole-archive -Clink-arg=-Wl,--dynamic-list=$rt.syms -Clink-arg=-lpthread -Clink-arg=-lrt -Clink-arg=-lm -Clink-arg=-ldl -Clink-arg=-lresolv"
printf 'RUSTFLAGS=%s\nTSAN_OPTIONS=%s\n' "$RUSTFLAGS" "$TSAN_OPTIONS" | tee -a "$report/toolchain.log"
cargo "${io[@]}" 2>&1 | tee "$report/io-build.log"
"$CARGO_TARGET_DIR/$target/debug/io-control" 2>&1 | tee "$report/io-control.log"
grep -Fx '32 loopback connections passed' "$report/io-control.log"
if grep -E '(WARNING|FATAL): ThreadSanitizer' "$report/io-control.log"; then exit 1; fi

# The sanitizer changes Rust's ABI. Build std even for this tiny fixture,
# using the very same target and instrumentation as the native library.
cat >"$work/Cargo.toml" <<'TOML'
[workspace]
[package]
name = "race-positive-control"
version = "0.0.0"
edition = "2024"
publish = false

[[bin]]
name = "race-positive-control"
path = "control.rs"
TOML
cargo +nightly build -Zbuild-std --target "$target" --manifest-path "$work/Cargo.toml" \
  2>&1 | tee "$report/control-build.log"
status=0
"$CARGO_TARGET_DIR/$target/debug/race-positive-control" >"$report/positive-control.log" 2>&1 || status=$?
printf 'positive control exit=%s\n' "$status" | tee -a "$report/toolchain.log"
if [[ $status != 66 ]] || ! grep -Fq 'ThreadSanitizer: data race' "$report/positive-control.log" ||
    ! grep -Eq 'control\.rs:[0-9]+' "$report/positive-control.log"; then
  cat "$report/positive-control.log"
  exit 1
fi
echo 'TSan positive control detected the intentional race and returned 66.'

args=(+nightly test -Zbuild-std --locked --target "$target" --manifest-path desktop/ext/wallpaper-native/Cargo.toml --lib)
cargo "${args[@]}" -- --test-threads=1 2>&1 | tee "$report/native.log"
grep -E 'test result: ok\. [1-9][0-9]{2,} passed; 0 failed' "$report/native.log"
export BWL_RACE_ROUNDS=128
for seed in 3669 362971 981247 422600 8675309; do
  BWL_RACE_SEED="$seed" cargo "${args[@]}" -- race_tests:: --nocapture --test-threads=1 \
    2>&1 | tee "$report/seed-$seed.log"
  grep -E 'test result: ok\. [3-9] passed; 0 failed' "$report/seed-$seed.log"
done
if grep -E '(WARNING|FATAL): ThreadSanitizer' "$report"/{native,seed-*}.log; then exit 1; fi
