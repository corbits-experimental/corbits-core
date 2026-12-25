//! What a run will know, as a program that writes a document holds it.

use std::any::Any;
use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::marker::PhantomData;
use std::ops::{Deref, Not};
use std::sync::{Arc, OnceLock};

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Map, Value};

use super::finite;
use super::step::ListOf;
use crate::event::Failure;
use crate::tool::ToolAnswer;
use crate::values::written;

/// A handle that was read: which step's, which adding of it, and the type it
/// had. No type is asked of one that is only named.
#[derive(Clone, Debug, PartialEq)]
pub struct Seen {
    pub step: String,
    pub serial: u64,
    pub gives: Option<&'static str>,
}

/// A selector as the document has it, what is wrong with it, and the handles
/// it was made of.
#[doc(hidden)]
#[derive(Clone, Debug)]
pub struct Read {
    pub(super) selector: Value,
    pub(super) faults: Vec<String>,
    pub(super) seen: Vec<Seen>,
}

impl Read {
    pub(super) fn new(selector: Value) -> Self {
        let (faults, seen) = (Vec::new(), Vec::new());
        Self {
            selector,
            faults,
            seen,
        }
    }

    pub(super) fn path(path: impl Into<String>) -> Self {
        Self::new(json!({ "from": path.into() }))
    }

    /// The selector of `part`, whose faults and handles are now this one's.
    pub(super) fn take(&mut self, part: Read) -> Value {
        for fault in part.faults {
            if !self.faults.contains(&fault) {
                self.faults.push(fault);
            }
        }
        for seen in part.seen {
            if !self.seen.contains(&seen) {
                self.seen.push(seen);
            }
        }
        part.selector
    }

    pub(super) fn of(key: &str, parts: impl IntoIterator<Item = Read>) -> Self {
        let mut all = Self::new(Value::Null);
        let parts: Vec<Value> = parts.into_iter().map(|part| all.take(part)).collect();
        all.selector = json!({ key: parts });
        all
    }

    /// Whether every one is true: the format says it as two equal lists.
    pub(super) fn all(mut each: Vec<Read>) -> Self {
        if each.len() == 1 {
            return each.remove(0);
        }
        let yes = Self::new(json!({ "literal": vec![true; each.len()] }));
        Self::of("equals", [Self::of("list", each), yes])
    }

    fn part(&self, part: &Part<'_>) -> Self {
        let mut read = self.clone();
        if let Part::Key(key) = part {
            if key.is_empty() || key.contains(['.', '[', ']']) {
                let why = format!("no path can say the key {key:?}, for its dots and brackets");
                read.faults.push(why);
            }
        }
        read.selector = into(&self.selector, part).unwrap_or_else(|| {
            let why = format!("{} holds no {part} that can be read", self.selector);
            read.faults.push(why);
            json!({ "literal": null })
        });
        read
    }
}

enum Part<'a> {
    Key(&'a str),
    Index(usize),
}

impl fmt::Display for Part<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Part::Key(key) => f.write_str(key),
            Part::Index(n) => write!(f, "item {n}"),
        }
    }
}

/// What a part of what a selector reads is read by.
fn into(selector: &Value, part: &Part<'_>) -> Option<Value> {
    let (kind, held) = selector.as_object()?.iter().next()?;
    match (kind.as_str(), part) {
        ("from", Part::Key(key)) => Some(json!({ "from": format!("{}.{key}", held.as_str()?) })),
        ("from", Part::Index(n)) => Some(json!({ "from": format!("{}[{n}]", held.as_str()?) })),
        ("literal", Part::Key(key)) => Some(json!({ "literal": held.get(key)? })),
        ("literal", Part::Index(n)) => Some(json!({ "literal": held.get(n)? })),
        ("object", Part::Key(key)) => held.get(key).cloned(),
        ("list", Part::Index(n)) => held.get(n).cloned(),
        ("firstOf", _) => {
            let each = held.as_array()?.iter().map(|one| into(one, part));
            Some(json!({ "firstOf": each.collect::<Option<Vec<_>>>()? }))
        }
        // A later operand wins; one written out says which keys it has. What
        // reads the run may hold the key or not, so no path says which.
        ("merge", Part::Key(key)) => {
            let mut last = held.as_array()?.iter().rev().skip_while(|one| {
                let object = one.get("object");
                object.is_some_and(|object| object.get(key).is_none())
            });
            let last = last.next()?;
            last.get("object").and_then(|_| into(last, part))
        }
        _ => None,
    }
}

/// A value a run will have: what it is started with, what a step gives, or a
/// part of one. It is what the async function would hold, written down as
/// where to read it, so nothing here can compute with it.
///
/// The fields are those of `T`, which `#[derive(Shaped)]` and `#[tool]` tell
/// of: `order.id` of a `Later<Order>` is a `Later<String>`. Hand one to a
/// method by reference, `&order.id`; `call!` and `later!` need no `&`.
pub struct Later<T> {
    read: Arc<Read>,
    fields: OnceLock<Box<dyn Any + Send + Sync>>,
    of: PhantomData<fn() -> T>,
}

impl<T> Clone for Later<T> {
    fn clone(&self) -> Self {
        Self::shared(self.read.clone())
    }
}

impl<T> fmt::Debug for Later<T> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Later({})", self.read.selector)
    }
}

/// The type of what Rust is not told. It is read as any, on your word, and a
/// worker finds out once the run is there.
#[derive(Debug)]
#[allow(clippy::exhaustive_enums, reason = "there is none")]
pub enum Unknown {}

/// What a tool that answers a `T` leaves in a document, for a `T` that is
/// neither text nor a struct: a tool's answer is text there, `800` is
/// `"800"`. It is read as a `String`. Have the tool answer a struct that
/// holds the `T` to read it as one.
#[derive(Debug)]
pub struct TextOf<T>(PhantomData<T>);

/// What a [`race`](super::race) gives: `winner`, the name of the racer that
/// won, and `output`, what that one gave.
#[derive(Debug)]
#[non_exhaustive]
pub struct Raced;

/// What a [`loop_while`](super::loop_while) gives: `output`, what the last
/// run gave, and `iterations`, how many there were.
#[derive(Debug)]
#[non_exhaustive]
pub struct Looped<O>(PhantomData<O>);

/// A type whose fields a document can read and write. The derives write it.
#[doc(hidden)]
#[diagnostic::on_unimplemented(
    message = "a document cannot be told the fields of `{Self}`",
    note = "add `#[derive(Shaped)]` to it; a value that is all known now can be bound with `let` before"
)]
pub trait Fields: 'static {
    type Read: Any + Send + Sync;
    fn read(of: &Place<'_>) -> Self::Read;
    /// The name in JSON of a field.
    fn json_name(field: &str) -> &str {
        field
    }
}

/// Where the fields of a value are read.
#[doc(hidden)]
#[derive(Debug)]
pub struct Place<'a>(&'a Read);

impl Place<'_> {
    pub fn field<T>(&self, name: &str) -> Later<T> {
        Later::made(self.0.part(&Part::Key(name)))
    }
}

impl<T: Fields> Deref for Later<T> {
    type Target = T::Read;

    fn deref(&self) -> &T::Read {
        let fields = self
            .fields
            .get_or_init(|| Box::new(T::read(&Place(&self.read))));
        fields.downcast_ref().expect("the fields of T")
    }
}

macro_rules! fields {
    ($of:ident $(<$t:ident>)? as $read:ident { $($(#[$doc:meta])* $field:ident: $ty:ty),+ }) => {
        #[doc(hidden)]
        #[derive(Debug)]
        #[allow(clippy::exhaustive_structs, reason = "it is read alone")]
        pub struct $read $(<$t>)? { $($(#[$doc])* pub $field: Later<$ty>),+ }
        impl $(<$t: 'static>)? Fields for $of $(<$t>)? {
            type Read = $read $(<$t>)?;
            fn read(of: &Place<'_>) -> Self::Read {
                $read { $($field: of.field(stringify!($field))),+ }
            }
        }
    };
}
fields!(Raced as RacedRead {
    /// The name of the racer that won.
    winner: String,
    /// What it gave.
    output: Unknown
});
fields!(Looped<O> as LoopedRead {
    /// What the last run gave.
    output: O,
    /// How many runs there were.
    iterations: u64
});
fields!(Failure as FailureRead {
    /// What a person reads.
    message: String,
    /// What a program branches on, where it has one.
    code: Option<String>
});

impl<T> Later<T> {
    fn shared(read: Arc<Read>) -> Self {
        let (fields, of) = (OnceLock::new(), PhantomData);
        Self { read, fields, of }
    }

    pub(super) fn made(read: Read) -> Self {
        Self::shared(Arc::new(read))
    }

    /// Whether it is the same JSON as `other`: the format's `equals`.
    pub fn equals(&self, other: impl Reads<T>) -> Later<bool> {
        Later::made(Read::of("equals", [(*self.read).clone(), other.given()]))
    }

    /// This, or `other` where this has no value, as what a skipped step gives
    /// has none: the format's `firstOf`. A `null` is a value. What a step
    /// under a `when` gives is read so: `laptop.or(&desk).or("none")`.
    pub fn or(&self, other: impl Reads<T>) -> Later<T> {
        let mut all = (*self.read).clone();
        let first = all.selector.take();
        let mut parts = match first.get("firstOf").and_then(Value::as_array) {
            Some(each) => each.clone(),
            None => vec![first],
        };
        parts.push(all.take(other.given()));
        all.selector = json!({ "firstOf": parts });
        Later::made(all)
    }

    /// This, or `null` where this has no value: what a step under a `when`
    /// gives, for an `Option` to take.
    pub fn optional(&self) -> Later<Option<T>> {
        let mut read = (*self.read).clone();
        let first = read.selector.take();
        read.selector = json!({ "firstOf": [first, { "literal": null }] });
        Later::made(read)
    }

    /// What is at a path in it, `lines[0].sku`, where its type tells no
    /// fields.
    pub fn path(&self, path: &str) -> Later<Unknown> {
        let mut read = (*self.read).clone();
        for part in path.split('.') {
            let (key, rest) = part.split_at(part.find('[').unwrap_or(part.len()));
            read = read.part(&Part::Key(key));
            for index in rest.split('[').skip(1) {
                match index.strip_suffix(']').and_then(|n| n.parse().ok()) {
                    Some(n) => read = read.part(&Part::Index(n)),
                    None => read.faults.push(format!("path {path} reads nothing")),
                }
            }
        }
        Later::made(read)
    }

    /// The same as a `U`, on your word: `let answer: Later<String> =
    /// asked.read();`. Nothing checks it before a run is there.
    pub fn read<U>(&self) -> Later<U> {
        Later::shared(self.read.clone())
    }
}

impl<T> Later<Vec<T>> {
    /// The item at this place, from 0.
    pub fn at(&self, index: usize) -> Later<T> {
        Later::made(self.read.part(&Part::Index(index)))
    }
}

impl Later<bool> {
    /// Whether it is false, which the format says as `equals` with `false`.
    #[allow(clippy::should_implement_trait, reason = "it does, for `!`")]
    pub fn not(&self) -> Later<bool> {
        self.equals(false)
    }
}

impl Not for Later<bool> {
    type Output = Later<bool>;
    fn not(self) -> Later<bool> {
        self.equals(false)
    }
}

impl Not for &Later<bool> {
    type Output = Later<bool>;
    fn not(self) -> Later<bool> {
        self.equals(false)
    }
}

/// A step that was added to a document. It stands for what the step will
/// give, a [`Later`] of that, and names the step to `after` and `compensate`.
pub struct StepRef<T> {
    pub(super) id: String,
    pub(super) serial: Option<u64>,
    output: Later<T>,
}

impl<T> Clone for StepRef<T> {
    fn clone(&self) -> Self {
        Self::new(&self.id, self.serial)
    }
}

impl<T> fmt::Debug for StepRef<T> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "StepRef({})", self.id)
    }
}

impl<T> Deref for StepRef<T> {
    type Target = Later<T>;
    fn deref(&self) -> &Later<T> {
        &self.output
    }
}

impl<T> StepRef<T> {
    /// The step that was added under this number, or, without one, the step
    /// of this id on the author's word.
    pub(super) fn new(id: &str, serial: Option<u64>) -> Self {
        let id = id.to_owned();
        let output = part_of(&id, "output", serial, Some(std::any::type_name::<T>()));
        Self { id, serial, output }
    }

    /// Its id.
    pub fn id(&self) -> &str {
        &self.id
    }

    /// Why it failed, for the step that stands in or cleans up.
    pub fn error(&self) -> Later<Failure> {
        part_of(&self.id, "error", self.serial, None)
    }

    /// What it was given.
    pub fn input(&self) -> Later<Unknown> {
        part_of(&self.id, "input", self.serial, None)
    }
}

fn part_of<T>(id: &str, field: &str, serial: Option<u64>, gives: Option<&'static str>) -> Later<T> {
    let mut read = Read::path(format!("steps.{id}.{field}"));
    read.seen.extend(serial.map(|serial| Seen {
        step: id.to_owned(),
        serial,
        gives,
    }));
    Later::made(read)
}

/// What can be given where a value is read: a [`Later`], a [`StepRef`], or a
/// value Rust has now, which the document then holds as it is. Sealed.
#[diagnostic::on_unimplemented(
    message = "`{Self}` cannot be given to a step",
    note = "give what a run will know, by reference (`&order.id`), or a value that is `Serialize`"
)]
pub trait Given {
    /// What it is a value of.
    type Value;
    #[doc(hidden)]
    fn given(&self) -> Read;
}

/// What is read as a `T`: a `Later<T>`, a step that gives one, a `T` known
/// now, or a `Later<Unknown>`, of which nobody knows. Sealed.
#[diagnostic::on_unimplemented(
    message = "a `{T}` is read here, and this is `{Self}`",
    label = "is no `{T}`",
    note = "give a `Later<{T}>`, a step that gives one, or a `{T}` known now",
    note = "a tool's bare number, list or bool is a `TextOf<..>`, for a document has it as text: have the tool answer a struct"
)]
pub trait Reads<T>: Given {}

/// What a run decides a `when` by. Sealed.
#[diagnostic::on_unimplemented(
    message = "a run decides this by what it knows, and this is `{Self}`",
    label = "is no `Later<bool>`",
    note = "ask it of the run: `&order.vip`, `answer.equals(\"yes\")`; for `<` and the rest have a `compute` step answer",
    note = "what this program knows now decides by Rust's own `if`: `if settings.vip {{ doc.add(..); }}`"
)]
pub trait Decides: Given {}

macro_rules! laters {
    ($($of:ident),+) => {$(
        impl<T> Given for $of<T> {
            type Value = T;
            fn given(&self) -> Read {
                (*self.read).clone()
            }
        }
        impl<T> Given for &$of<T> {
            type Value = T;
            fn given(&self) -> Read {
                (*self.read).clone()
            }
        }
        laters!(reads $of);
        laters!(reads & $of);
    )+};
    (reads $($of:tt)+) => {
        impl<T: Told> Reads<T> for $($of)+<T> {}
        impl<T: Told> Reads<T> for $($of)+<Unknown> {}
        // What is always there is there where it might not be.
        impl<T: Told> Reads<Option<T>> for $($of)+<T> {}
        impl<T> Reads<String> for $($of)+<TextOf<T>> {}
        impl<T, I> Reads<ListOf<I>> for $($of)+<Vec<T>> where Later<T>: Reads<I> {}
        impl<I> Reads<ListOf<I>> for $($of)+<Unknown> {}
        impl Decides for $($of)+<bool> {}
        impl Decides for $($of)+<Unknown> {}
    };
}
laters!(Later, StepRef);

impl<T: Serialize> Given for T {
    type Value = T;
    fn given(&self) -> Read {
        let mut read = Read::new(json!({ "literal": null }));
        let value = finite::check(self)
            .and_then(|()| written("a value written into it", self).map_err(|why| why.to_string()));
        match value {
            Ok(value) => read.selector = json!({ "literal": value }),
            Err(why) => read.faults.push(why),
        }
        read
    }
}
impl<T: Serialize + DeserializeOwned> Reads<T> for T {}
impl<T: Serialize + DeserializeOwned> Reads<T> for &T {}
impl<T: Serialize + DeserializeOwned> Reads<T> for &&T {}
impl Reads<String> for &str {}
impl Reads<String> for &&str {}
impl Reads<Option<String>> for &str {}
impl<T: Serialize + Reads<I>, I> Reads<ListOf<I>> for Vec<T> {}
impl<T: Serialize + Reads<I>, I> Reads<ListOf<I>> for &Vec<T> {}
impl<S: Given> Reads<Unknown> for S {}

/// The first of these that has a value: [`Later::or`] of many, as a loop
/// makes them.
pub fn first_of<V: Given>(all: impl IntoIterator<Item = V>) -> Later<V::Value> {
    Later::made(Read::of("firstOf", all.into_iter().map(|one| one.given())))
}

/// A list of what each reads.
pub fn list<V: Given>(items: impl IntoIterator<Item = V>) -> Later<Vec<V::Value>> {
    Later::made(Read::of("list", items.into_iter().map(|one| one.given())))
}

/// An object whose keys are known only as the program runs. One whose keys
/// Rust knows is a struct's: `later!(Drafts { style, facts })`.
pub fn object() -> Object {
    Object {
        parts: Vec::new(),
        rest: Read::new(Value::Null),
    }
}

/// What [`object`] makes. It goes where no type is known; [`read`](Self::read)
/// says what it is where one is.
#[derive(Clone, Debug)]
#[must_use = "it is handed to a step or to `output`"]
pub struct Object {
    parts: Vec<Piece>,
    /// The faults and the handles of them all.
    rest: Read,
}

#[derive(Clone, Debug)]
enum Piece {
    Keys(Map<String, Value>),
    Spread(Value),
}

impl Object {
    /// Gives it this key.
    pub fn with(mut self, key: impl Into<String>, value: impl Given) -> Self {
        let (key, value) = (key.into(), self.rest.take(value.given()));
        if !matches!(self.parts.last(), Some(Piece::Keys(_))) {
            self.parts.push(Piece::Keys(Map::new()));
        }
        if let Some(Piece::Keys(keys)) = self.parts.last_mut() {
            if keys.contains_key(&key) {
                let why = format!("an object is given its key {key:?} twice");
                self.rest.faults.push(why);
            }
            keys.insert(key, value);
        }
        self
    }

    /// Gives it every key of another object, over those it has: the format's
    /// `merge`.
    pub fn merge(mut self, other: impl Given) -> Self {
        let other = self.rest.take(other.given());
        self.parts.push(Piece::Spread(other));
        self
    }

    /// The same as a `T`, on your word: nothing checks that its keys are
    /// those of a `T`.
    pub fn read<T>(&self) -> Later<T> {
        Later::made(self.given())
    }
}

impl Given for Object {
    type Value = Unknown;
    fn given(&self) -> Read {
        let mut read = self.rest.clone();
        let mut parts = self.parts.iter().map(|part| match part {
            Piece::Keys(keys) => json!({ "object": keys }),
            Piece::Spread(one) => one.clone(),
        });
        read.selector = match (&self.parts[..], parts.next()) {
            (_, None) => json!({ "object": {} }),
            ([Piece::Keys(_)], Some(one)) => one,
            (_, Some(one)) => {
                let all: Vec<Value> = std::iter::once(one).chain(parts).collect();
                json!({ "merge": all })
            }
        };
        read
    }
}

impl Given for &Object {
    type Value = Unknown;
    fn given(&self) -> Read {
        (*self).given()
    }
}

/// A type a document reads: text, a number, a list, or one that says its
/// fields by `#[derive(Shaped)]`. Sealed.
#[diagnostic::on_unimplemented(
    message = "a document does not know `{Self}`",
    note = "add `#[derive(Shaped)]` to `{Self}`: it tells what its fields are in JSON"
)]
pub trait Told {
    /// What there is of it in a document once a tool answered it.
    type Read;
}
macro_rules! told {
    ($($of:ty),+) => {$(impl Told for $of { type Read = TextOf<$of>; })+};
}
told!(
    (),
    bool,
    char,
    f32,
    f64,
    i8,
    i16,
    i32,
    i64,
    isize,
    u8,
    u16,
    u32,
    u64,
    usize
);
impl Told for String {
    type Read = String;
}
impl Told for Value {
    type Read = Unknown;
}
impl Told for ToolAnswer {
    type Read = Unknown;
}
impl<T> Told for Vec<T> {
    type Read = TextOf<Vec<T>>;
}
impl<T> Told for Option<T> {
    type Read = Unknown;
}
impl<K, V, H> Told for HashMap<K, V, H> {
    type Read = Self;
}
impl<K, V> Told for BTreeMap<K, V> {
    type Read = Self;
}
