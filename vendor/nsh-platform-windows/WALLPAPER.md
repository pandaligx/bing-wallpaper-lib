# Windows rendering in the portable launcher

Backdrop shaders read Direct2D pixels using the source bitmap's alpha mode. The opaque DXGI swap chain and premultiplied offscreen targets require different staging bitmaps. An opaque target supplies alpha 255 to the shader. The test `shader_readback_preserves_picture_for_opaque_and_transparent_targets` alternates both formats on the same reader.

The launcher uses the project's copy of `nsh-platform-windows` 0.7.2, upstream commit `0c29b5e3351128f489fe53bfb167160801707191`. Scrollable views follow the smooth wheel preference (enabled by default). Wheel notches use the native scroll animator and precision input retains its native deltas.

The launcher opts into continuous presentation while its window is visible. The opaque flip-sequential swap chain uses three preserved buffers and a maximum frame latency of two. DXGI's latency waitable object paces submission. This allows CPU and GPU work to overlap across one refresh interval. Composed transparent windows and hosts without continuous presentation keep two buffers. A minimized or cloaked window stops requesting presentations.

`gfx.rs` tracks the damage since each buffer was last presented. It reconstructs newly created or resized buffers before repeating an unchanged scene. Keep the damage history, idle priming and the registered wait together when updating the host. The regression test is `gfx::flip_history_tests::repairs_every_buffer_before_repeating_a_scene`.

Use `scripts/measure-windows-scroll.ps1` with both `notches` and `precision`. Pair PresentMon's displayed frame intervals with the desktop pixel samples. `observerSkippedFrames` counts Windows desktop-duplication frames that were combined before the sample could be read. Those pixels cannot be compared. The optional `-Seconds` and `-WarmupSeconds` allow longer runs. Build the portable launcher with the project's static CRT flags and run the import check and offline single-file test on the resulting binary.

Centered windows fit their complete frame within the selected monitor’s physical work area. Windows DPI and display changes shrink an oversized normal frame on its destination monitor. The centered_opening_fits_physical_work_area_at_desktop_dpis test exercises open_at on a real hidden HWND against scaled work areas with left and bottom taskbars. The font fixture used by the upstream text tests is in tests/fonts, with its upstream license.
