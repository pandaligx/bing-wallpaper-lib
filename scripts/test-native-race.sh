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
export TSAN_OPTIONS=halt_on_error=1:exitcode=66
export RUSTFLAGS='-Zsanitizer=thread -Cforce-frame-pointers=yes'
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
if [[ $status != 66 ]] || ! grep -Fq 'ThreadSanitizer: data race' "$report/positive-control.log"; then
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
