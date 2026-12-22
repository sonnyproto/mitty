//! Console entry point. Keep GUI subsystem settings out of the Windows CLI.
fn main() {
    if std::env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "--desktop")
    {
        mitty_lib::run();
        return;
    }
    std::process::exit(mitty_lib::run_cli());
}
