//! Steps awaited at once. The branches run one at a time, in the order given,
//! each to its next wait, and again only once it was woken.

use std::fmt;
use std::future::{poll_fn, Future};
use std::pin::{pin, Pin};
use std::sync::Arc;
use std::task::{Context, Poll};
use std::vec;

use super::spot::{Round, Watched};

/// Whichever of two was first: see [`race`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Either<A, B> {
    /// The first of the two.
    Left(A),
    /// The second.
    Right(B),
}

impl<T> Either<T, T> {
    /// What either gave, where both give the same.
    pub fn into_inner(self) -> T {
        let (Self::Left(gave) | Self::Right(gave)) = self;
        gave
    }
}

/// Waits for the first of two, and drops the other. `tokio::select!` does
/// too, when it is told `biased;`: without, it looks at its branches in a
/// random order. [`first`] takes any number.
pub async fn race<A, B>(a: impl Future<Output = A>, b: impl Future<Output = B>) -> Either<A, B> {
    let (mut a, mut b) = (pin!(a), pin!(b));
    poll_fn(|cx| {
        if let Poll::Ready(a) = a.as_mut().poll(cx) {
            return Poll::Ready(Either::Left(a));
        }
        b.as_mut().poll(cx).map(Either::Right)
    })
    .await
}

/// The branches of a group, each at its place.
struct Branches<F> {
    all: Vec<Option<(Pin<Box<F>>, Watched)>>,
    /// How many of them have not ended.
    live: usize,
    round: Arc<Round>,
}

impl<F: Future> Branches<F> {
    fn new() -> Self {
        Self {
            all: Vec::new(),
            live: 0,
            round: Arc::default(),
        }
    }

    fn begin(&mut self, one: F) {
        let spot = self.round.spot(self.all.len());
        self.all.push(Some((Box::pin(one), spot)));
        self.live += 1;
    }

    /// Runs the branch to its next wait, or to what it ends with.
    fn poll(&mut self, at: usize) -> Option<F::Output> {
        let (one, spot) = self.all[at].as_mut()?;
        let Poll::Ready(output) = spot.poll(|cx| one.as_mut().poll(cx)) else {
            return None;
        };
        self.all[at] = None;
        self.live -= 1;
        Some(output)
    }
}

/// Waits for the first of them, gives which it was and what it gave, and
/// drops the others.
///
/// # Panics
///
/// When there are none, for it would wait for ever.
///
/// ```
/// # use corbits_core::workflow::{first, Flow};
/// # use corbits_core::{Failure, ToolName};
/// # const QUOTE: ToolName<serde_json::Value, u32> = ToolName::new("quote");
/// async fn fastest(flow: Flow, shops: Vec<serde_json::Value>) -> Result<u32, Failure> {
///     let (shop, cents) = first(shops.iter().map(|shop| flow.call_tool(QUOTE, shop))).await;
///     println!("shop {shop} was first");
///     cents
/// }
/// ```
#[track_caller]
pub fn first<F: Future>(all: impl IntoIterator<Item = F>) -> First<F> {
    let mut branches = Branches::new();
    all.into_iter().for_each(|one| branches.begin(one));
    assert!(branches.live > 0, "first was given nothing to wait for");
    First(branches)
}

/// What [`first`] gives, to be awaited.
//
// A type of its own, as the two below: an `async fn` would hold the iterator
// it was given, and a closure in that has the compiler find a workflow's
// future "not general enough" to be `Send`.
#[must_use = "futures do nothing until they are awaited"]
pub struct First<F>(Branches<F>);

// Each branch is pinned by itself.
impl<F> Unpin for First<F> {}

impl<F: Future> Future for First<F> {
    type Output = (usize, F::Output);

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        let branches = &mut self.0;
        branches.round.is_called_by(cx);
        let mut woken = branches.round.take().into_iter();
        let ended = woken.find_map(|at| Some((at, branches.poll(at)?)));
        ended.map_or(Poll::Pending, Poll::Ready)
    }
}

/// Waits for all of them, at most `most` under way at a time, and gives what
/// they gave in the order they are in.
///
/// # Panics
///
/// When `most` is 0 and there is one to run.
///
/// ```
/// # use corbits_core::workflow::{at_most, Flow};
/// # use corbits_core::{Failure, ToolName};
/// # const FETCH: ToolName<serde_json::Value, String> = ToolName::new("fetch");
/// async fn fetch_all(flow: Flow, pages: Vec<serde_json::Value>) -> Result<Vec<String>, Failure> {
///     let pages = at_most(3, pages.iter().map(|page| flow.call_tool(FETCH, page))).await;
///     pages.into_iter().collect()
/// }
/// ```
#[track_caller]
pub fn at_most<F: Future>(most: usize, all: impl IntoIterator<Item = F>) -> AtMost<F> {
    AtMost(Group::new("at_most", most, all))
}

/// What [`at_most`] gives, to be awaited.
#[must_use = "futures do nothing until they are awaited"]
pub struct AtMost<F: Future>(Group<F, F::Output>);

impl<F: Future> Unpin for AtMost<F> {}

impl<F: Future> Future for AtMost<F> {
    type Output = Vec<F::Output>;

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        let gave = self.0.poll(cx, Ok::<_, std::convert::Infallible>);
        gave.map(|gave| gave.unwrap_or_else(|never| match never {}))
    }
}

/// As [`at_most`], but the first failure is the answer, and drops the rest.
///
/// # Panics
///
/// As [`at_most`].
#[track_caller]
pub fn try_at_most<T, E, F>(most: usize, all: impl IntoIterator<Item = F>) -> TryAtMost<F, T>
where
    F: Future<Output = Result<T, E>>,
{
    TryAtMost(Group::new("try_at_most", most, all))
}

/// What [`try_at_most`] gives, to be awaited.
#[must_use = "futures do nothing until they are awaited"]
pub struct TryAtMost<F, T>(Group<F, T>);

impl<F, T> Unpin for TryAtMost<F, T> {}

impl<T, E, F: Future<Output = Result<T, E>>> Future for TryAtMost<F, T> {
    type Output = Result<Vec<T>, E>;

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        self.0.poll(cx, |gave| gave)
    }
}

/// Runs each to its next wait, then fills the places of those that ended,
/// and so round until none does.
struct Group<F, T> {
    most: usize,
    rest: vec::IntoIter<F>,
    branches: Branches<F>,
    gave: Vec<Option<T>>,
}

impl<F: Future, T> Group<F, T> {
    #[track_caller]
    fn new(of: &str, most: usize, all: impl IntoIterator<Item = F>) -> Self {
        let rest: Vec<F> = all.into_iter().collect();
        assert!(most > 0 || rest.is_empty(), "{of}(0, ..) would run nothing");
        Self {
            most,
            rest: rest.into_iter(),
            branches: Branches::new(),
            gave: Vec::new(),
        }
    }

    fn poll<E>(
        &mut self,
        cx: &Context<'_>,
        keep: impl Fn(F::Output) -> Result<T, E>,
    ) -> Poll<Result<Vec<T>, E>> {
        let branches = &mut self.branches;
        branches.round.is_called_by(cx);
        loop {
            while branches.live < self.most {
                let Some(next) = self.rest.next() else { break };
                branches.begin(next);
                self.gave.push(None);
            }
            let live = branches.live;
            if live == 0 {
                let gave = std::mem::take(&mut self.gave);
                return Poll::Ready(Ok(gave.into_iter().flatten().collect()));
            }
            for at in branches.round.take() {
                if let Some(output) = branches.poll(at) {
                    self.gave[at] = Some(keep(output)?);
                }
            }
            // One that wakes itself meanwhile has its turn once whoever
            // polls this one had his.
            if branches.live == live {
                return Poll::Pending;
            }
        }
    }
}

impl<F> fmt::Debug for First<F> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("First")
    }
}

impl<F: Future> fmt::Debug for AtMost<F> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("AtMost")
    }
}

impl<F, T> fmt::Debug for TryAtMost<F, T> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("TryAtMost")
    }
}
