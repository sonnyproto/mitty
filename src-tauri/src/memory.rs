use sysinfo::{Pid, ProcessesToUpdate, System};

pub fn current_process_rss_mb() -> f64 {
    let mut sys = System::new();
    let pid = Pid::from_u32(std::process::id());
    sys.refresh_processes(ProcessesToUpdate::Some(&[pid]), true);
    let bytes = sys.process(pid).map(|p| p.memory()).unwrap_or(0);
    let mb = bytes as f64 / (1024.0 * 1024.0);
    (mb * 10.0).round() / 10.0
}
