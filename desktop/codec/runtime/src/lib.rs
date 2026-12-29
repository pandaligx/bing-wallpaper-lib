//! Private Windows-only bridge. Both the Rust desktop player and NSH's video host
//! link this same crate. A single in-process image is shared by both consumers.
#![cfg(windows)]

mod api;
pub mod asset;
mod preview;

pub use api::{Decoder, Image, activate, active, has_system_video, verify};
pub use preview::{Clock, Frame, Preview, bind_preview, clear_preview};
