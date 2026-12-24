//! The ids a run has used.

use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::sync::{Arc, RwLock, RwLockReadGuard};

use serde::{Deserialize, Deserializer, Serialize, Serializer};

/// The ids a run has used, served as a record of `true`.
///
/// A log only grows, so the states folded from one another share one list
/// and each knows how much of it is its own: adding an id and cloning the
/// set take constant time, however many ids the run holds. A fold that
/// departs from a list another fold already extended copies its own part.
#[derive(Clone, Default)]
pub struct IdSet {
    list: Arc<RwLock<List>>,
    len: usize,
}

#[derive(Default)]
struct List {
    order: Vec<Arc<str>>,
    at: HashMap<Arc<str>, usize>,
}

impl List {
    fn push(&mut self, id: Arc<str>) {
        self.at.insert(id.clone(), self.order.len());
        self.order.push(id);
    }
}

impl IdSet {
    /// Whether the run has used `id`.
    pub fn has(&self, id: &str) -> bool {
        self.list().at.get(id).is_some_and(|at| *at < self.len)
    }

    fn list(&self) -> RwLockReadGuard<'_, List> {
        self.list.read().expect("never poisoned")
    }

    /// The set's own ids, in the order added.
    fn own(&self) -> Vec<Arc<str>> {
        self.list().order[..self.len].to_vec()
    }

    /// Whether this holds what `earlier` does because it was made of it, by
    /// adding to it.
    pub(crate) fn goes_on_from(&self, earlier: &Self) -> bool {
        Arc::ptr_eq(&self.list, &earlier.list) && earlier.len <= self.len
    }

    pub(super) fn add(&mut self, id: &str) {
        if self.has(id) {
            return;
        }
        if !self.extend(id) {
            let mut list = List::default();
            self.own().into_iter().for_each(|id| list.push(id));
            list.push(id.into());
            self.list = Arc::new(RwLock::new(list));
        }
        self.len += 1;
    }

    /// Whether the shared list holds `id` next after this set's own, put
    /// there now or by another fold of the same log.
    fn extend(&self, id: &str) -> bool {
        let mut list = self.list.write().expect("never poisoned");
        if let Some(next) = list.order.get(self.len) {
            return **next == *id;
        }
        list.push(id.into());
        true
    }
}

impl PartialEq for IdSet {
    fn eq(&self, other: &Self) -> bool {
        // One lock at a time: two sets compared both ways at once would
        // otherwise wait on each other.
        self.len == other.len
            && (Arc::ptr_eq(&self.list, &other.list) || self.own().iter().all(|id| other.has(id)))
    }
}

impl fmt::Debug for IdSet {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_set().entries(self.own()).finish()
    }
}

impl Serialize for IdSet {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_map(self.own().iter().map(|id| (&**id, true)))
    }
}

impl<'de> Deserialize<'de> for IdSet {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let ids = BTreeMap::<String, bool>::deserialize(deserializer)?;
        let mut set = Self::default();
        for id in ids.keys() {
            set.add(id);
        }
        Ok(set)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of(ids: &[&str]) -> IdSet {
        let mut set = IdSet::default();
        for id in ids {
            set.add(id);
        }
        set
    }

    #[test]
    fn a_set_never_holds_what_another_added_to_the_list_they_share() {
        let mut first = of(&["a"]);
        let mut second = first.clone();
        first.add("b");
        assert!(first.has("b") && !second.has("b"));
        second.add("c");
        assert!(second.has("a") && second.has("c") && !second.has("b"));
        assert!(!first.has("c"));
        assert_eq!(second, of(&["c", "a"]));
        assert_ne!(first, second);
    }

    #[test]
    fn folds_of_the_same_log_keep_sharing_one_list() {
        let mut first = of(&["a"]);
        let mut second = first.clone();
        first.add("b");
        second.add("b");
        second.add("b");
        assert!(Arc::ptr_eq(&first.list, &second.list));
        assert_eq!(first, second);
        assert_eq!(
            serde_json::to_string(&second).unwrap(),
            r#"{"a":true,"b":true}"#
        );
    }
}
