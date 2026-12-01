"""Trace the pinned Linux test host's photo callbacks in this disposable build."""
from pathlib import Path
import sys

path = Path(sys.argv[1]) / "src/image.rs"
s = path.read_text()
def patch(old, new):
    global s
    assert s.count(old) == 1, old
    s = s.replace(old, new)
patch("let run = move |value: T| {", 'let run = move |value: T| { eprintln!("GLASS post {id} {:?}",std::thread::current().name());')
patch("let f = WAITING.with_borrow_mut(|w| w.remove(&id));", 'let f = WAITING.with_borrow_mut(|w| w.remove(&id)); eprintln!("GLASS dispatch {id} exists={} {:?}", f.is_some(),std::thread::current().name());')
patch("let (id, done) = on_main(move |result| {", 'let (id, done) = on_main(move |result| {')
patch("let ticket = images().load(", 'eprintln!("GLASS fetch {id} length={} size={:?}",source.uri.len(),want); let ticket = images().load(')
patch("if WAITING.with_borrow(|w| w.contains_key(&id)) {", 'eprintln!("GLASS fetch-return {id} pending={}", WAITING.with_borrow(|w|w.contains_key(&id))); if WAITING.with_borrow(|w| w.contains_key(&id)) {')
patch("if self.ticket.is_some() {", 'if self.ticket.is_some() { eprintln!("GLASS forget {}",self.ids.0);')
patch("let Some(image) = s.image.as_mut().filter(|i| i.generation == generation) else {\n            return;\n        };\n        image.load = None;\n        let mut hook", 'eprintln!("GLASS loaded node={id} gen={generation} live={:?} handler={} ok={}",s.image.as_ref().map(|i|i.generation),events.contains(EventKind::Load),result.is_ok()); let Some(image) = s.image.as_mut().filter(|i| i.generation == generation) else { return; }; image.load = None; let mut hook')
s=s.replace('eprintln!("GLASS ', 'trace!("GLASS ')
s=s.replace('glib::MainContext::default().invoke(move || {', 'glib::MainContext::default().invoke_with_priority(glib::Priority::HIGH_IDLE, move || {')
marker='pub use nsh_core::image::loader::AssetBase;'
assert marker in s
s=s.replace(marker, marker + '''
macro_rules! trace {
    ($($arg:tt)*) => {
        if let Some(path) = std::env::var_os("NSH_GTK_TRACE") {
            use std::io::Write as _;
            if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
                let _ = writeln!(f, $($arg)*);
            }
        }
    }
}
''')
path.write_text(s)
