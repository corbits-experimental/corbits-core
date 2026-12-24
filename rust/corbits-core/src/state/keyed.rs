//! A map by id that the states of a long run share piece by piece.

use std::collections::BTreeMap;
use std::fmt;
use std::iter::Map;
use std::ops::Index;
use std::sync::Arc;

use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::event::Id;

/// The most entries of a piece. One is copied to change an entry of it while
/// another state holds it too, and so is the list of the pieces.
const MOST: usize = 64;

type Piece<V> = Arc<Vec<(Id, V)>>;

/// Values by the id each is held under, in the order of the ids.
///
/// A run has as many steps as it takes, and a state is changed at every
/// event while the one before it is still read. So it is kept in pieces of
/// a few entries: a clone copies one pointer, and a change the piece it is
/// in, not the whole map.
#[derive(Clone)]
pub struct Keyed<V> {
    /// Each piece has an entry, and its ids are all less than the next one's.
    pieces: Arc<Vec<Piece<V>>>,
    len: usize,
}

impl<V> Keyed<V> {
    /// How many entries it holds.
    pub fn len(&self) -> usize {
        self.len
    }

    /// Whether it holds none.
    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    /// The value held under `id`.
    pub fn get(&self, id: &str) -> Option<&V> {
        let piece = self.pieces.get(self.piece_of(id)?)?;
        let at = piece.binary_search_by(|(held, _)| held.as_str().cmp(id));
        at.ok().map(|at| &piece[at].1)
    }

    /// Whether anything is held under `id`.
    pub fn contains_key(&self, id: &str) -> bool {
        self.get(id).is_some()
    }

    /// Every id with its value, in the order of the ids.
    pub fn iter(&self) -> Iter<'_, V> {
        Iter {
            pieces: self.pieces.iter(),
            piece: [].iter(),
            left: self.len,
        }
    }

    /// Every id, in order.
    pub fn keys(&self) -> Keys<'_, V> {
        self.iter().map(|(id, _)| id)
    }

    /// Every value, in the order of the ids.
    pub fn values(&self) -> Values<'_, V> {
        self.iter().map(|(_, value)| value)
    }

    /// The piece `id` is in, or would be: the last that begins at or before
    /// it.
    fn piece_of(&self, id: &str) -> Option<usize> {
        let after = (self.pieces).partition_point(|piece| piece[0].0.as_str() <= id);
        (!self.pieces.is_empty()).then(|| after.saturating_sub(1))
    }
}

impl<V: Clone> Keyed<V> {
    pub(crate) fn get_mut(&mut self, id: &str) -> Option<&mut V> {
        let of = self.piece_of(id)?;
        let at = self.pieces[of].binary_search_by(|(held, _)| held.as_str().cmp(id));
        let at = at.ok()?;
        let piece = Arc::make_mut(&mut Arc::make_mut(&mut self.pieces)[of]);
        Some(&mut piece[at].1)
    }

    pub(crate) fn insert(&mut self, id: Id, value: V) {
        let Some(of) = self.piece_of(&id) else {
            self.pieces = Arc::new(vec![Arc::new(vec![(id, value)])]);
            self.len = 1;
            return;
        };
        let pieces = Arc::make_mut(&mut self.pieces);
        let piece = Arc::make_mut(&mut pieces[of]);
        match piece.binary_search_by(|(held, _)| held.cmp(&id)) {
            Ok(at) => piece[at].1 = value,
            Err(at) => {
                piece.insert(at, (id, value));
                self.len += 1;
                if piece.len() > MOST {
                    let rest = piece.split_off(MOST / 2);
                    pieces.insert(of + 1, Arc::new(rest));
                }
            }
        }
    }
}

/// The ids of a [`Keyed`], in order.
pub type Keys<'a, V> = Map<Iter<'a, V>, fn((&'a Id, &'a V)) -> &'a Id>;

/// The values of a [`Keyed`], in the order of their ids.
pub type Values<'a, V> = Map<Iter<'a, V>, fn((&'a Id, &'a V)) -> &'a V>;

/// The entries of a [`Keyed`], in the order of their ids.
pub struct Iter<'a, V> {
    pieces: std::slice::Iter<'a, Piece<V>>,
    piece: std::slice::Iter<'a, (Id, V)>,
    left: usize,
}

// Derived, it would ask that `V` is one too.
impl<V> Clone for Iter<'_, V> {
    fn clone(&self) -> Self {
        Self {
            pieces: self.pieces.clone(),
            piece: self.piece.clone(),
            left: self.left,
        }
    }
}

impl<V> fmt::Debug for Iter<'_, V> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Iter({} left)", self.left)
    }
}

impl<'a, V> Iterator for Iter<'a, V> {
    type Item = (&'a Id, &'a V);

    fn next(&mut self) -> Option<Self::Item> {
        loop {
            if let Some((id, value)) = self.piece.next() {
                self.left -= 1;
                return Some((id, value));
            }
            self.piece = self.pieces.next()?.iter();
        }
    }

    fn size_hint(&self) -> (usize, Option<usize>) {
        (self.left, Some(self.left))
    }
}

impl<V> ExactSizeIterator for Iter<'_, V> {}

impl<'a, V> IntoIterator for &'a Keyed<V> {
    type Item = (&'a Id, &'a V);
    type IntoIter = Iter<'a, V>;

    fn into_iter(self) -> Iter<'a, V> {
        self.iter()
    }
}

impl<V> Default for Keyed<V> {
    fn default() -> Self {
        Self {
            pieces: Arc::default(),
            len: 0,
        }
    }
}

impl<V> Index<&str> for Keyed<V> {
    type Output = V;

    /// # Panics
    ///
    /// When nothing is held under `id`.
    fn index(&self, id: &str) -> &V {
        self.get(id)
            .unwrap_or_else(|| panic!("nothing is held under {id:?}"))
    }
}

impl<V: Clone> FromIterator<(Id, V)> for Keyed<V> {
    fn from_iter<T: IntoIterator<Item = (Id, V)>>(entries: T) -> Self {
        let mut keyed = Self::default();
        for (id, value) in entries {
            keyed.insert(id, value);
        }
        keyed
    }
}

impl<V: PartialEq> PartialEq for Keyed<V> {
    fn eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.pieces, &other.pieces)
            || self.len == other.len && self.iter().eq(other.iter())
    }
}

impl<V: fmt::Debug> fmt::Debug for Keyed<V> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_map().entries(self).finish()
    }
}

impl<V: Serialize> Serialize for Keyed<V> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_map(self)
    }
}

impl<'de, V: Clone + Deserialize<'de>> Deserialize<'de> for Keyed<V> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let entries = BTreeMap::<Id, V>::deserialize(deserializer)?;
        Ok(entries.into_iter().collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(n: usize) -> Id {
        Id::new(format!("s{n}")).unwrap()
    }

    #[test]
    fn it_holds_what_a_map_does_in_whatever_order_it_comes() {
        let mut keyed = Keyed::default();
        let mut map = BTreeMap::new();
        // 7 and 1,000 have no divisor in common, so each comes once.
        for n in (0..1_000).map(|n| n * 7 % 1_000) {
            keyed.insert(id(n), n);
            map.insert(id(n), n);
        }
        keyed.insert(id(40), 0);
        map.insert(id(40), 0);
        *keyed.get_mut("s41").unwrap() += 1;
        *map.get_mut("s41").unwrap() += 1;
        assert!(keyed.iter().eq(map.iter()));
        assert_eq!(keyed.len(), 1_000);
        assert!(map.iter().all(|(id, n)| keyed[id] == *n));
        assert_eq!((keyed.get("s"), keyed.get("t")), (None, None));
        let json = serde_json::to_string(&keyed).unwrap();
        assert_eq!(json, serde_json::to_string(&map).unwrap());
        assert_eq!(serde_json::from_str::<Keyed<usize>>(&json).unwrap(), keyed);
    }

    #[test]
    fn a_change_leaves_the_clone_as_it_was_and_shares_the_rest_with_it() {
        let whole: Keyed<usize> = (0..1_000).map(|n| (id(n), n)).collect();
        let mut changed = whole.clone();
        changed.insert(id(500), 0);
        assert_eq!((whole["s500"], changed["s500"]), (500, 0));
        let shared = whole.pieces.iter().zip(changed.pieces.iter());
        let shared = shared.filter(|(a, b)| Arc::ptr_eq(a, b)).count();
        assert_eq!(shared, whole.pieces.len() - 1);
    }
}
