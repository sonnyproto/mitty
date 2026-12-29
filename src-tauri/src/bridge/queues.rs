//! One FIFO per live project session, plus a separate FIFO for window lifecycle
//! changes. Only waiting connections need channels. Idle sessions cost nothing.
use crate::worker::ProjectRuntime;
use std::{
    collections::{hash_map::Entry, HashMap, VecDeque},
    sync::{mpsc, Arc, Mutex},
};

#[derive(Clone, Copy, Eq, Hash, PartialEq)]
enum Lane {
    Lifecycle,
    Project(usize),
}

#[derive(Default)]
pub(super) struct Queues(Mutex<HashMap<Lane, VecDeque<mpsc::Sender<()>>>>);

pub(super) struct Turn<'a> {
    queues: &'a Queues,
    lane: Lane,
}

impl Queues {
    pub(super) fn lifecycle(&self) -> Result<Turn<'_>, String> {
        self.enter(Lane::Lifecycle)
    }

    pub(super) fn project<'a>(&'a self, rt: &'a Arc<ProjectRuntime>) -> Result<Turn<'a>, String> {
        // The borrow keeps this runtime alive through the turn. Reopening the
        // same folder gets its own queue even if a previous export is finishing.
        self.enter(Lane::Project(Arc::as_ptr(rt) as usize))
    }

    fn enter(&self, lane: Lane) -> Result<Turn<'_>, String> {
        let wait = {
            let mut lanes = self.0.lock().map_err(|e| e.to_string())?;
            match lanes.entry(lane) {
                Entry::Vacant(slot) => {
                    slot.insert(VecDeque::new());
                    None
                }
                Entry::Occupied(mut slot) => {
                    let (tx, rx) = mpsc::channel();
                    slot.get_mut().push_back(tx);
                    Some(rx)
                }
            }
        };
        if let Some(wait) = wait {
            wait.recv().map_err(|e| e.to_string())?;
        }
        Ok(Turn { queues: self, lane })
    }
}

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        let mut lanes = self.queues.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(pending) = lanes.get_mut(&self.lane) {
            while let Some(next) = pending.pop_front() {
                if next.send(()).is_ok() {
                    return;
                }
            }
            lanes.remove(&self.lane);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        thread,
        time::{Duration, Instant},
    };

    fn wait_for(queues: &Queues, lane: Lane, count: usize) {
        let deadline = Instant::now() + Duration::from_secs(3);
        while queues.0.lock().unwrap().get(&lane).map(VecDeque::len) != Some(count) {
            assert!(Instant::now() < deadline, "connection did not queue");
            thread::yield_now();
        }
    }

    #[test]
    fn waiting_requests_stay_in_order_while_other_projects_and_close_proceed() {
        let queues = Queues::default();
        let a = Lane::Project(1);
        let b = Lane::Project(2);
        let (tx, rx) = mpsc::channel();
        thread::scope(|scope| {
            let exporting = queues.enter(a).unwrap();
            for n in 1..=3 {
                let tx = tx.clone();
                let queues = &queues;
                scope.spawn(move || {
                    let _turn = queues.enter(a).unwrap();
                    tx.send(n).unwrap();
                });
                wait_for(queues, a, n);
            }
            scope.spawn(|| {
                let _turn = queues.enter(b).unwrap();
                let _close = queues.lifecycle().unwrap();
                tx.send(0).unwrap();
            });
            assert_eq!(rx.recv_timeout(Duration::from_secs(3)).unwrap(), 0);
            drop(exporting);
            for n in 1..=3 {
                assert_eq!(rx.recv_timeout(Duration::from_secs(3)).unwrap(), n);
            }
        });
        assert!(queues.0.lock().unwrap().is_empty());
    }

    #[test]
    fn reopening_a_folder_does_not_inherit_the_old_sessions_queue() {
        let dir = tempfile::tempdir().unwrap();
        let open = || {
            let lease = ProjectRuntime::try_lease(dir.path()).unwrap().unwrap();
            ProjectRuntime::open(dir.path().to_owned(), None, lease).unwrap()
        };
        let queues = Queues::default();
        let old = open();
        let export = queues.project(&old).unwrap();
        old.shutdown();
        let new = open();
        let queues = &queues;
        thread::scope(|scope| {
            let (tx, rx) = mpsc::channel();
            scope.spawn(move || {
                let _new = queues.project(&new).unwrap();
                tx.send(new.edit_lock().is_ok()).unwrap();
            });
            assert!(rx.recv_timeout(Duration::from_secs(3)).unwrap());
            drop(export);
        });
        assert!(old.edit_lock().is_err());
    }
}
