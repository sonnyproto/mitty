use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use sysinfo::{Pid, ProcessesToUpdate, System};

pub fn current_process_rss_mb() -> f64 {
    // All projects display the same process footprint. A burst of media
    // completions should only sample the OS once per second.
    static SAMPLE: Mutex<Option<(Instant, f64)>> = Mutex::new(None);
    let mut sample = SAMPLE.lock().unwrap_or_else(|err| err.into_inner());
    if let Some((when, mb)) = *sample {
        if when.elapsed() < Duration::from_secs(1) {
            return mb;
        }
    }
    let mut sys = System::new();
    let pid = Pid::from_u32(std::process::id());
    sys.refresh_processes(ProcessesToUpdate::Some(&[pid]), true);
    let bytes = sys.process(pid).map(|p| p.memory()).unwrap_or(0);
    let mb = bytes as f64 / (1024.0 * 1024.0);
    let mb = (mb * 10.0).round() / 10.0;
    *sample = Some((Instant::now(), mb));
    mb
}
