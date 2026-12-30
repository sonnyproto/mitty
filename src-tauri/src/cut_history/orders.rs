//! An episode owns the order of its acts. Never snapshot or restore their cuts.
use super::{CutHistory, Direction, Revision, MAX_EDITS};
use crate::{
    models::{EpisodeInfo, ProjectStructure},
    sequence,
    worker::ProjectRuntime,
};
use serde::Deserialize;
use std::{
    collections::{HashSet, VecDeque},
    path::Path,
};

#[derive(Deserialize)]
#[serde(untagged)]
pub(crate) enum OrderChange {
    Set(Vec<String>),
    Step(Direction),
}

pub(super) struct OrderHistory {
    head: Revision,
    names: Vec<String>,
    undo: VecDeque<Vec<String>>,
    redo: Vec<Vec<String>>,
}

impl CutHistory {
    // Both the file and the folder list matter. Adding an act can change the
    // effective order without changing a byte of order.json.
    fn check_order(&mut self, path: &Path, names: &[String], head: &Revision) {
        if self
            .orders
            .get(path)
            .is_some_and(|h| h.head != *head || h.names != names)
        {
            self.orders.remove(path);
        }
    }

    pub(super) fn order_status(
        &mut self,
        root: &Path,
        ep: &EpisodeInfo,
        names: &[String],
    ) -> Result<(bool, bool), String> {
        let path = sequence::order_path(root, ep)?;
        if self.orders.contains_key(&path) {
            self.check_order(&path, names, &Revision::read(&path)?);
        }
        Ok(self
            .orders
            .get(&path)
            .map_or((false, false), |h| (!h.undo.is_empty(), !h.redo.is_empty())))
    }
}

impl ProjectRuntime {
    pub(crate) fn order_acts(
        &self,
        previous: &EpisodeInfo,
        change: OrderChange,
    ) -> Result<ProjectStructure, String> {
        let mut history = self.edit_lock()?;
        self.order_acts_locked(&mut history, previous, change)
    }

    pub(crate) fn order_acts_locked(
        &self,
        history: &mut CutHistory,
        previous: &EpisodeInfo,
        change: OrderChange,
    ) -> Result<ProjectStructure, String> {
        let ep = self.resolve_episode(Some(&previous.id), Some(previous.implicit_root))?;
        let path = sequence::order_path(&self.root, &ep)?;
        let head = Revision::read(&path)?;
        let current = sequence::ordered(&self.root, &ep)?;
        history.check_order(&path, &current, &head);
        if previous.acts != current {
            return Err("revision conflict: act order changed, refresh before reordering".into());
        }

        let names = match &change {
            OrderChange::Set(names) => names,
            OrderChange::Step(direction) => {
                let next = history.orders.get(&path).and_then(|h| match direction {
                    Direction::Undo => h.undo.back(),
                    Direction::Redo => h.redo.last(),
                });
                let Some(names) = next else {
                    return self.structure();
                };
                names
            }
        };
        if names == &current {
            return self.structure();
        }
        if names.len() != current.len()
            || names.iter().collect::<HashSet<_>>() != current.iter().collect::<HashSet<_>>()
        {
            return Err("include each act in this episode exactly once".into());
        }
        if head != Revision::read(&path)? {
            return Err("revision conflict: act order changed during the edit".into());
        }
        sequence::save_order(&self.root, &ep, names)?;
        let names = names.clone();
        let saved = Revision::read(&path)?;
        let entry = history.orders.entry(path).or_insert_with(|| OrderHistory {
            head,
            names: Vec::new(),
            undo: VecDeque::new(),
            redo: Vec::new(),
        });
        entry.head = saved;
        entry.names = names;
        match change {
            OrderChange::Set(_) => {
                entry.undo.push_back(current);
                entry.redo.clear();
                if entry.undo.len() > MAX_EDITS {
                    entry.undo.pop_front();
                }
            }
            OrderChange::Step(Direction::Undo) => {
                entry.undo.pop_back();
                entry.redo.push(current);
            }
            OrderChange::Step(Direction::Redo) => {
                entry.redo.pop();
                entry.undo.push_back(current);
            }
        }
        self.structure()
    }
}
