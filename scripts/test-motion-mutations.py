"""Focused regression mutations for the desktop media library and updater.

Run after the dependencies are cached. Every mutant is compiled in a disposable
source copy, executes a named test, and must fail that test (not the build).
"""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
NATIVE = Path("desktop/ext/wallpaper-native")
IMPORT = "motion/import.rs"
FILES = "motion/files.rs"
INVALID = "rejects_non_video_portrait_truncated_malicious_and_changing_sources"
DROP = "dialog_paths_and_local_drops_resolve_to_the_same_file"
FAVORITES = "offline_favorites_are_idempotent_and_keep_imported_identity"
CLEANUP = "cleanup_is_bound_to_one_file_and_one_parent"
RELEASE = "fixed_windows_name_keeps_legacy_alias_and_is_never_a_path"
CACHE = "player_cache_rechecks_both_files_and_cancellation"
REMOVAL = "motion/removal.rs"
STALE = "cancelled_stale_or_replaced_download_is_kept"
UNCHANGED = "a_quiet_refresh_requires_the_same_source_full_recent_window_and_unchanged_file"
CASES = [
    ("refresh-region", "catalog.rs", "self.source == source", "true", UNCHANGED),
    ("refresh-window", "catalog.rs", "self.recent == recent", "self.recent.first() == recent.first()", UNCHANGED),
    ("refresh-content", "catalog.rs", "crate::naming::digest(cache).is_ok_and(|hash| hash == self.cache_sha256)", "cache.is_file()", UNCHANGED),
    ("import-ownership", REMOVAL, "key.id != 0 || r.copied", "true", "removing_imports_never_unlinks_an_original_or_an_unknown_legacy_file"),
    ("delete-stale-confirmation", REMOVAL, "selection.token == token", "!token.is_empty()", STALE),
    ("receipt-changed", REMOVAL, "current.token == self.selection.token", "true", STALE),
    ("read-only-stop", REMOVAL, "!current.managed || !m.permissions().readonly()", "true", "read_only_file_stays_in_the_library_after_a_failed_deletion"),
    ("poster-low-resolution", "spotlight_media.rs", "size.width >= 320 || size.height >= 180", "size.width >= 128", "a_legacy_placeholder_is_not_a_gallery_card"),
    ("route-egress", "motion/network.rs", "self.paths.contains(p)", "self.paths.iter().any(|q| q.0 == p.0)", "rotating_resolver_order_keeps_samples_but_new_egress_drops_them"),
    ("route-throughput", "motion/network.rs", "0.3 * sample + 0.7 * rate", "sample", "measured_download_overrides_bursty_probe_until_samples_expire"),
    ("route-family", "motion/network.rs", "paths[1..=n].rotate_right(1)", "paths[1..=n].rotate_right(0)", "system_preference_and_alternate_family_share_first_pair"),
    ("stalled-body", "motion/network/assets.rs", "if routes.is_empty() || kind == Asset::Cover", "if true", "preview_races_a_stalled_body_but_never_duplicates_a_fast_path"),
    ("changed-output", "motion/desktop.rs", "self.key == c.key && self.display == c.display", "self.key == c.key", "retry_is_bound_to_the_selected_video_and_display"),
    ("changed-video", "motion/desktop.rs", "self.key == c.key && self.display == c.display", "self.display == c.display", "retry_is_bound_to_the_selected_video_and_display"),
    ("poster-crop", "motion/media.rs", "src.rsplit_once(\"/media/\").map(|(_, media)| media)", "Some(src)", "favorites_reuse_only_matching_verified_poster_crops_offline"),
    ("poster-corrupt", "motion/media.rs", "catalog::read(path, POSTER_LIMIT).is_some_and(|data| tile_valid(&data))", "path.is_file()", "favorites_reuse_only_matching_verified_poster_crops_offline"),
    ("stale-original", "motion/media.rs", "current == hash", "current.len() == hash.len()", CACHE),
    ("cache-poison", "motion/media.rs", "actual == hash", "actual.len() == hash.len()", CACHE),
    ("cancelled-read", IMPORT, 'ensure!(!cancelled(total), "motion.closed");', 'let _ = cancelled(total);', CACHE),
    ("extension", IMPORT, "&& video_extension(src)", "", INVALID),
    ("landscape", "motion/mp4.rs", "super::site::landscape(width, height)", "width > 0 && height > 0", INVALID),
    ("codec", IMPORT, 'b"mp4v"', 'b"mp4v" | b"zzzz"', INVALID),
    ("short-copy", IMPORT, "total == length", "total <= length", INVALID),
    ("drop-query", IMPORT, "&& value.query().is_none()", "", DROP),
    ("adopt", IMPORT, "if adopt {", "if !adopt {", "same_folder_is_adopted_without_copy_and_removed_files_are_not_listed"),
    ("collision", IMPORT, "temp.persist_noclobber(", "temp.persist(", "copies_once_does_not_replace_and_never_uses_a_site_id"),
    ("local-id", FILES, "&& !b.is_ascii_uppercase()", "", INVALID),
    ("local-id-size", FILES, "hash.len() == 64", "hash.len() >= 63", INVALID),
    ("keep-local-link", "motion/catalog.rs", 'if !name.starts_with("video:") {', 'if name.starts_with("video:") {', FAVORITES),
    ("unsave", "motion/catalog.rs", "all.retain(|a| a.slug != name)", "all.retain(|a| a.slug == name)", FAVORITES),
    ("prerelease", "release.rs", "release.pre.is_empty() && release.build.is_empty()", "release.build.is_empty()", "github_latest_checks_the_signature_and_pins_a_stable_tag"),
    ("moving-exe", "release.rs", "/download/v{expected}/{filename}", "/latest/download/{filename}", "github_latest_checks_the_signature_and_pins_a_stable_tag"),
    ("duplicate-platform", "release.rs", "candidates.next().is_none()", "true", RELEASE),
    ("legacy-version", "release.rs", "windows && asset.filename == versioned", "windows", RELEASE),
    ("rollback", "installer.rs", "if let Err(e) = launch(current)", "if let Err(e) = launch(current).or(Ok::<(), anyhow::Error>(()))", "failed_launch_restores_original_and_keeps_unrelated_files"),
    ("renamed-temp", "installer.rs", "next.disable_cleanup(true);", "next.disable_cleanup(false);", "activation_never_removes_a_reused_temporary_name"),
    ("stage-unlink", "installer.rs", "let _ = fs::remove_dir(&self.0);", "let _ = &self.0;", "staging_preserves_unexpected_contents_and_recovery_files"),
]
if os.name == "nt":
    CASES += [
        ('retry-cap', 'motion/watch.rs', '_ => 30_000,', '_ => 250,', 'repeated_losses_back_off_with_no_restart_storm'),
        ('repeat-repair', 'motion/watch.rs', 'if self.repaired {', 'if !self.repaired {', 'stalled_surface_with_a_ticking_clock_repairs_once_then_replaces'),
        ('pause-honored', 'motion/watch.rs', 'if suspended {', 'if !suspended {', 'a_transient_end_is_rewound_but_an_explicit_pause_is_preserved'),
        ('frozen-with-clock', 'motion/watch.rs', 'if self.has_counter => a != b', 'if self.has_counter => a == b', 'stalled_surface_with_a_ticking_clock_repairs_once_then_replaces'),
        ("parent", "upgrade_cleanup.rs", "&& dir.parent() == Some(parent)", "", CLEANUP),
        ("upgrade-suffix", "upgrade_cleanup.rs", "s.len() == 6", "s.len() >= 6", CLEANUP),
        ("backup-replaced", "upgrade_cleanup.rs", "identity(&file)? == *id", "identity(&file).is_ok()", CLEANUP),
    ]


def exercise(directory, report):
    for project_path in ("src", "assets/data", "desktop/codec/runtime", NATIVE):
        shutil.copytree(ROOT / project_path, directory / project_path,
                        ignore=shutil.ignore_patterns("target", ".nsh"))
    for project_path in ("desktop/icon.png", "desktop/windows/compatibility.manifest", "desktop/nsh.json"):
        target = directory / project_path
        target.parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(ROOT / project_path, target)
    manifest = directory / NATIVE / "Cargo.toml"
    env = dict(os.environ, BING_WALLPAPER_TEST_PROFILE=str(directory / "profile"))
    env.setdefault("CARGO_TARGET_DIR", str(ROOT / "target" / "motion-mutations"))
    filters = sorted({case[-1] for case in CASES})

    def run(test_filters):
        result = subprocess.run(
            ["cargo", "test", "--locked", "--offline", "--manifest-path", str(manifest),
             "--lib", "--", "--test-threads=1", *test_filters],
            env=env, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            encoding="utf-8", errors="replace", check=False, timeout=900,
        )
        return result.returncode, result.stdout

    def baseline():
        status, output = run(filters)
        if status or not all(f"::{name} ... ok" in output for name in filters):
            raise RuntimeError("The unchanged test suite must pass.\n" + output[-2200:])

    baseline()
    rows = []
    for name, file, before, after, test in CASES:
        source = directory / NATIVE / "src" / file
        original = source.read_bytes()
        if original.count(before.encode()) != 1:
            raise RuntimeError(f"Outdated anchor for {name} in {file}")
        try:
            source.write_bytes(original.replace(before.encode(), after.encode()))
            status, output = run([test])
        finally:
            source.write_bytes(original)
        killed = status != 0 and f"::{test} ... FAILED" in output and "test result: FAILED" in output
        result = "killed" if killed else "survived" if not status else "error"
        rows.append(dict(name=name, file=file, test=test, result=result))
        print(f"{name}: {result}", flush=True)
        if not killed:
            print(output[-1100:], flush=True)
    baseline()
    if report:
        report.write_text(json.dumps(rows, indent=2) + "\n", encoding="utf-8")
    if any(row["result"] != "killed" for row in rows):
        raise SystemExit("Some mutations survived or could not be tested")
    print(f"PASS: {len(rows)} mutations, both clean baselines passed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", type=Path)
    args = parser.parse_args()
    scratch = ROOT / "target"
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=scratch, prefix="motion-mutations-") as work:
        exercise(Path(work), args.report)
