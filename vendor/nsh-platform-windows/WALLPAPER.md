# Windows rendering in the portable launcher

The launcher uses the project's copy of `nsh-platform-windows` 0.7.2, upstream commit `0c29b5e3351128f489fe53bfb167160801707191`. Archive and local gallery lists use direct wheel input (`smoothWheel={false}`).

The launcher opts into continuous presentation while its window is visible. The opaque flip-sequential swap chain uses three preserved buffers and a maximum frame latency of two. DXGI's latency waitable object paces submission. This allows CPU and GPU work to overlap across one refresh interval. Composed transparent windows and hosts without continuous presentation keep two buffers. A minimized or cloaked window stops requesting presentations.

`gfx.rs` tracks the damage since each buffer was last presented. It reconstructs newly created or resized buffers before repeating an unchanged scene. Keep the damage history, idle priming and the registered wait together when updating the host. The regression test is `gfx::flip_history_tests::repairs_every_buffer_before_repeating_a_scene`.

Use `scripts/measure-windows-scroll.ps1` with both `notches` and `precision`. Pair PresentMon's displayed frame intervals with the desktop pixel samples. `observerSkippedFrames` counts Windows desktop-duplication frames that were combined before the sample could be read. Those pixels cannot be compared. The optional `-Seconds` and `-WarmupSeconds` allow longer runs. Build the portable launcher with the project's static CRT flags and run the import check and offline single-file test on the resulting binary.
