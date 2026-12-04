// No console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

// The app lives in lib.rs so Android can load it as a library (mobile_entry_point).
fn main() {
    rumbo_lib::run();
}
