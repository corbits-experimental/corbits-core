//! A cache of a fixed size.

use std::collections::{BTreeMap, HashMap};
use std::hash::Hash;

/// At most `most` values, the one used longest ago out first.
pub(crate) struct Recent<K, V> {
    most: usize,
    uses: u64,
    /// Each value and when it was last used.
    held: HashMap<K, (u64, V)>,
    by_use: BTreeMap<u64, K>,
}

impl<K: Clone + Eq + Hash, V> Recent<K, V> {
    pub fn new(most: usize) -> Self {
        Self {
            most,
            uses: 0,
            held: HashMap::new(),
            by_use: BTreeMap::new(),
        }
    }

    pub fn get(&mut self, key: &K) -> Option<&V> {
        let (used, value) = self.held.get_mut(key)?;
        self.by_use.remove(used);
        self.uses += 1;
        *used = self.uses;
        self.by_use.insert(self.uses, key.clone());
        Some(value)
    }

    pub fn insert(&mut self, key: K, value: V) {
        self.remove(&key);
        self.uses += 1;
        self.by_use.insert(self.uses, key.clone());
        self.held.insert(key, (self.uses, value));
        while self.held.len() > self.most {
            let Some((_, oldest)) = self.by_use.pop_first() else {
                break;
            };
            self.held.remove(&oldest);
        }
    }

    pub fn remove(&mut self, key: &K) {
        if let Some((used, _)) = self.held.remove(key) {
            self.by_use.remove(&used);
        }
    }

    pub fn retain(&mut self, keeps: impl Fn(&V) -> bool) {
        self.held.retain(|_, (_, value)| keeps(value));
        self.by_use.retain(|_, key| self.held.contains_key(key));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_value_used_longest_ago_makes_room() {
        let mut recent = Recent::new(2);
        recent.insert("a", 1);
        recent.insert("b", 2);
        assert_eq!(recent.get(&"a"), Some(&1));
        recent.insert("c", 3);
        assert_eq!(recent.get(&"b"), None);
        assert_eq!(
            (recent.get(&"a").copied(), recent.get(&"c")),
            (Some(1), Some(&3))
        );
        recent.retain(|value| *value == 3);
        assert_eq!((recent.held.len(), recent.by_use.len()), (1, 1));
    }
}
