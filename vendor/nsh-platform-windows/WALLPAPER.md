# Windows rendering in the portable launcher

The launcher integrates the [0.11.1 host](https://github.com/longbridge/nsh/releases/tag/v0.11.1), including the new transform-aware drawing path, SVG resource limits, file picker and text caches. Our window-adapter patches stay local to this crate and `nsh-engine`. When rebasing, compare the contents of `src/` against the crate with SHA-256 `2ecad63c4d7d325f0b0e1ab5a165e9d3aa09af63e77a7c0d43c24fab56faa931` before running the rendering and scroll tests. The tests require the [upstream font fixtures](tests/fonts/NOTICE.md). The clipped IME undo regression uses a hidden window as in [NSH #7982](https://github.com/longbridge/nsh/pull/7982). Its earlier windowless surface could lose RichEdit undo records under load. The change only affects the test fixture.

The host retains the upstream backdrop filter repair, the DirectWrite layout and rounded geometry cache changes, and the Win32 pointer focus correction. Both window render paths expand DXGI present damage to include the visible output of backdrop readers. Repairs to older flip buffers stay local to that buffer. A filter that covers the window gets one whole-frame pass. The ordinary gallery still uses partial redraws. [Backdrop filters](https://github.com/longbridge/nsh/pull/3986) · [DirectWrite and rounded geometry](https://github.com/longbridge/nsh/pull/3892) · [Pointer focus](https://github.com/longbridge/nsh/pull/4006)

When a glass button grows or shrinks under the pointer, its backdrop texture samples the screen rectangle that the scaled button covers. The shader samples a texture in local coordinates after the inverse transform and the window scale have been applied. The native test `scaled_lens_reads_the_screen_rectangle_it_covers` checks the sample size and the colors on either side of a fixed edge at three scales.

The portable Windows host patches `nsh-engine` from crates.io 0.11.1 (crate checksum `f9154cf6b78569057173bb8b08c7d66e9a798b7e344ef4ba2e9128c2cf7e5dc1`). With the host's `window-adapter` feature, the shader device first tries the DX12 adapter with the same DXGI LUID as the D3D11 window. Other backends remain available when that adapter cannot open. The diagnostic report records the shader device, shared-texture fallback count and the recent main-window presentation rates sampled by the toolbar.

Backdrop shaders read Direct2D pixels using the source bitmap's alpha mode. The opaque DXGI swap chain and premultiplied offscreen targets require different staging bitmaps. An opaque target supplies alpha 255 to the shader. The test `shader_readback_preserves_picture_for_opaque_and_transparent_targets` alternates both formats on the same reader.

On Windows, a missing frame-latency signal triggers a device-health check after one second. A removed device or three successive timeouts in the visible foreground window release the old graphics resources. The host releases old flip chains and flushes deferred D3D11 destruction before assigning a new device to the same HWND. During driver changes the window retries creation with WARP. Software mode redraws on changes and uses fallback materials without probing a separate shader device. A display change can restore hardware drawing and glass effects. For local verification, `scripts/test-windows-graphics-recovery.py EXE OUTPUT` checks interactive recovery and launches the same executable again with the process-local `NSH_WINDOWS_FORCE_WARP=1`. The script simulates the timeout notification without changing installed drivers.

The launcher uses the project's copy of `nsh-platform-windows` 0.11.1, upstream commit `9b9260cd8ce04e797729e424c6188f79715bce85`. Scrollable views follow the smooth wheel preference (enabled by default). Wheel notches use the native scroll animator. With smooth scrolling enabled, a continuous vertical precision gesture distributes a packet across the current frame and the following two in a 3:4:1 ratio. This covers a late packet pair with a mean delay of three quarters of a frame and preserves total travel. The first packet is immediate. A reversal flushes any pending distance in order before applying the new movement. Detached views cannot consume a previous gesture's pending input. Horizontal scroll, zoom, snapping and direct input with smoothing off keep native behavior.

To reproduce timing drift, capture 45 seconds of precision input at the display frequency using `scripts/measure-windows-scroll.ps1 -InputMode precision -PrecisionEventsPerSecond 170 -Seconds 45 -TraceTimeline` on a 170 Hz display, specifying the executable and output directory. Repeat with `-PairedPrecision` to deliver the same distance and number of packets in pairs. Compare the wheel times, repeated pixel samples and DXGI accumulated frame counts separately. The first raw second includes the input generator's start delay and time to the first visible response.

The hardware main window has two presentation paths. A plain HWND uses four flip-sequential buffers at 144 Hz or above and three at lower rates. A DirectComposition base used for the window backdrop now uses three at 144 Hz or above and two otherwise. The extra slot lets Direct2D prepare the next gallery frame while the compositor displays the previous one. At 170 Hz, using four buffers for the base added about one refresh of wheel latency. Other composition layers, secondary windows and software devices keep two buffers. An unsupported three-buffer request retries with two.

The waitable queue limit remains fixed for each chain. A monitor change or display mode switch rechecks the refresh tier after live resize. Minimized and cloaked windows stop requesting presentations. For the high-refresh regression, exercise both `window_state::tests::*_changes_its_queue_only_across_refresh_classes` cases and record `scripts/measure-windows-scroll.ps1 -TraceTimeline -Maximized`. Compare input-to-first-change time, the first and final seconds, the steady interval and the counts of frames coalesced by desktop duplication.

`gfx.rs` tracks the damage since each buffer was last presented. It reconstructs newly created or resized buffers before repeating an unchanged scene. Keep the damage history, idle priming and the registered wait together when updating the host. The regression test is `gfx::flip_history_tests::repairs_every_buffer_before_repeating_a_scene`.

During a title-bar drag DWM moves the last presented picture. During a live resize the continuous HWND renders each completed layout into a private Direct2D bitmap and scales the picture to the entire flip buffer. Windows can then stretch the last complete picture while the next layout runs. With a layout outstanding, further WM_SIZE messages mark the client rectangle for resampling. The host reads the latest rectangle when the worker finishes and again on button release. This also handles a direction change while the worker is busy. The private bitmap can reuse monitor-sized storage across sizes. If the final dimensions differ from the original buffer, the host retires the drag-sized flip chain and opens a chain at the final client resolution on the same D3D11 device. Overlays see that resolution when they initialize the new chain.

The opaque continuous hardware HWND keeps a clean Direct2D scene. Each flip starts with a GPU copy of that scene and the correct D3D11 render target and viewport. The overlay can paint outside NSH damage during Present. Its previous digits and position never become part of NSH's source image. Only current scene damage is redrawn. Idle frames use the same DXGI Present entry point. The native test `idle_flip_replaces_external_overlay_pixels_with_the_clean_scene` exercises a complete buffer rotation.

Run `scripts/test-windows-gamepp.py EXE OUTPUT PRESENTMON TESSDATA` with GamePP's compact top bar enabled. The test captures the original bar, including while the bottom-right grip is held, and pairs each reading with the preceding second of this process's displayed frames on the Windows performance counter. On released windows it also looks for extra copies of the photographed FPS label.

Floating gallery controls use the active Direct2D device for blur, tint, rim and pointer highlights. Opening a back-to-top button while scrolling therefore does not need the DX12 renderer. Preview and dialog lenses still use native WGSL when supported.

Live backdrop shaders use a staging texture per lens. The paint pass queues a GPU copy and a later display tick reads it with `D3D11_MAP_FLAG_DO_NOT_WAIT`. Offscreen captures still read synchronously. A reversed smooth mouse notch discards the previous direction's remaining travel and starts at the visible offset. To measure repeated reversals, use `measure-windows-scroll.ps1 -InputMode notches -NotchesPerSecond 40 -ReverseEverySeconds 0.45 -Maximized` together with the usual executable, output and PresentMon arguments. Inspect visible pixel intervals in addition to displayed frames.

Run `scripts/test-windows-window-motion.py EXE OUTPUT --live` for the physical drag check. Add `--timing-only` to time window geometry without screen capture. For large sustained resizes use `--stress-observer PATH_TO_VISIBLE_FRAMES_EXE` with the desktop-duplication probe built from `scripts/windows-visible-frames.cpp`; `--preview` exercises the photo dialog. The test records whole-client and edge black samples, combined frames, actual window size range and release size. The Windows live-drag setting is restored on exit.

Run `scripts/test-windows-photo-resize.py EXE OUTPUT` to track the photograph itself. The probe matches two features at calibrated widths, then follows their separation as the real window grip is moved back and forth. Each leg reports fixed-region pixel change intervals, changes in the feature separation and the distance from settled geometry. The raw timestamped observations and a screenshot of the measured wallpaper accompany the results. Pass `--leg-seconds 0.8` for faster direction changes. At 100% display scaling, `--gallery` tracks a fixed rectangle inside the first gallery thumbnail and saves both endpoint screenshots for inspection.

Use `scripts/measure-windows-scroll.ps1` with both `notches` and `precision`. Pair PresentMon's displayed frame intervals with the desktop pixel samples. `observerSkippedFrames` counts Windows desktop-duplication frames that were combined before the sample could be read. Those pixels cannot be compared. The optional `-Seconds` and `-WarmupSeconds` allow longer runs. Build the portable launcher with the project's static CRT flags and run the import check and offline single-file test on the resulting binary.

Centered windows fit their complete frame within the selected monitor’s physical work area. Windows DPI and display changes shrink an oversized normal frame on its destination monitor. The centered_opening_fits_physical_work_area_at_desktop_dpis test exercises open_at on a real hidden HWND against scaled work areas with left and bottom taskbars. The font fixture used by the upstream text tests is in tests/fonts, with its upstream license.

## Running the Windows backend tests

From the repository root, run the same features as the portable launcher. The two exclusions write to the actual Windows login registry or system clipboard. Reserve those for a disposable Windows account.

```powershell
cargo test --locked --manifest-path vendor/nsh-platform-windows/Cargo.toml --target x86_64-pc-windows-msvc --lib --no-default-features --features js,net,svg,webp,video,window-adapter -- --test-threads=1 --skip login_item::tests::the_value_is_written_marked_and_removed_in_the_registry --skip system::tests::what_a_window_puts_on_the_clipboard_is_owned_by_it
```

The device-loss test waits for a frame slot in each window before injecting an error. A deferred paint would leave the injected error pending. Both windows must recover and present on a newer device generation.

The selection tests use a thread-local clipboard. On some Windows language packs DirectWrite splits one run of CJK text into several adjacent runs. The layout comparison checks the exact glyphs, fonts, positions, offsets and UTF-16 cluster indices when that happens. It keeps the existing comparisons for color layers, trimming signs, right-to-left runs, line metrics and attachments.

Three unit tests require an active display to exercise caret blinking, the GPU view's scale and main-thread presentation. After creating the window, each fixture supplies an active display to the current thread's NSH model and restores its original state on drop. Screen lock and power event tests still exercise the original lifecycle. Frame measurements require a real foreground window and are discarded if the session locks.

## Silent video

The project separates the additive `video` feature from NSH's full `media` feature. The desktop executable uses only `video`. Upstream development hosts that select `media` retain audio and video. The portable host delay-loads MFPlat and verifies that its video entry points exist. Keep the dependency check in `scripts/check_windows_imports.ps1` when upgrading the platform crate.

The optional playback path shares `desktop/codec/runtime` with the desktop worker. A preview can use it only while the Rust extension grants the exact, checked local URI to the current request. The renderer receives ready frames from a bounded worker queue and transfers them into its own Direct3D texture on the UI thread. Switching cards or closing the viewer invalidates that grant. See [the playback notes](../../desktop/MOTION.md) for the pinned component and isolated test commands.

When the last window is hidden, `Surface::visibility_changed` frees the swap chain
and GPU caches immediately. The gallery drops its image leases after 420 ms and
evicts decoded pixels at 600 ms. The existing single process-memory release runs
after 1.8 s only if the same idle interval is still active. This leaves NSH's
idle collector time to visit detached nodes (300 ms of quiet and one second
between collections) before trimming the working set. Restore and rapid
minimize/restore must preserve the independent desktop player. Recheck both
private bytes and the working set after any change to this ordering.

## Embedded gallery images

The portable host installs one immutable NSH `ReadAsset` callback before opening the bundled window. The application maps only an indexed Spotlight image ID to a byte slice. The Windows image loader and the release hook share this callback’s identity so they derive the same cache key. Directory and development server bases keep priority. Confirm that a cold, offline gallery renders after rebasing `src/image.rs`, including cards far outside the first page.
