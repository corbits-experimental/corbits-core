//! The places of a function that are woken by themselves: the function as a
//! whole, and each branch of a [group](super::group). Of a thousand branches
//! that wait, only the one whose step has its answer is run on.
//!
//! They tell too whether the function waits for its steps alone. A step
//! keeps no waker of a spot, only a way to it, so one kept is kept by a
//! future of somebody else.

use std::cell::RefCell;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::task::{Context, Wake, Waker};

/// What is locked here is whole at every moment, whoever panicked.
pub(super) fn locked<T>(what: &Mutex<T>) -> MutexGuard<'_, T> {
    what.lock().unwrap_or_else(PoisonError::into_inner)
}

/// What is known of the futures a function waits for.
#[derive(Default)]
pub(super) struct Awaited {
    /// Something of the function's hands its futures wakers of its own.
    pub is_nested: AtomicBool,
    /// How many branches a future of somebody else's keeps the waker of.
    strangers: AtomicUsize,
}

impl Awaited {
    pub fn has_strangers(&self) -> bool {
        self.strangers.load(Ordering::Relaxed) > 0
    }
}

/// The function being run on this thread, and the spot of it.
#[derive(Clone)]
struct Here {
    awaited: Arc<Awaited>,
    spot: Weak<Spot>,
    waker: Waker,
}

thread_local! {
    static HERE: RefCell<Option<Here>> = const { RefCell::new(None) };
}

fn here() -> Option<Here> {
    HERE.try_with(|here| here.borrow().clone()).ok().flatten()
}

/// Whether the function these futures are of is being run on this thread.
pub(super) fn is_run_here(awaited: &Arc<Awaited>) -> bool {
    let is_it = HERE.try_with(|here| {
        let here = here.borrow();
        here.as_ref()
            .is_some_and(|h| Arc::ptr_eq(&h.awaited, awaited))
    });
    // A thread that ends has dropped this, and may yet drop a workflow it
    // held: what runs then is a function being dropped.
    is_it.unwrap_or(true)
}

struct Back(Option<Here>);

impl Drop for Back {
    fn drop(&mut self) {
        let was = self.0.take();
        // Dropped with nothing borrowed.
        let _here = HERE.with_borrow_mut(|here| std::mem::replace(here, was));
    }
}

fn run_at<T>(at: Here, code: impl FnOnce() -> T) -> T {
    let was = HERE.try_with(|here| here.borrow_mut().replace(at));
    let _back = was.ok().map(Back);
    code()
}

/// One that waits to be polled again.
pub(super) struct Spot {
    is_woken: AtomicBool,
    /// The group it is a branch of, and which.
    of: Option<(Arc<Round>, usize)>,
}

impl Spot {
    fn watched(of: Option<(Arc<Round>, usize)>) -> Watched {
        let spot = Arc::new(Self {
            is_woken: AtomicBool::new(false),
            of,
        });
        Watched {
            waker: Waker::from(spot.clone()),
            spot,
            stranger: None,
        }
    }

    /// That of a whole function.
    pub fn root() -> Watched {
        Self::watched(None)
    }
}

impl Wake for Spot {
    fn wake(self: Arc<Self>) {
        self.wake_by_ref();
    }

    fn wake_by_ref(self: &Arc<Self>) {
        if self.is_woken.swap(true, Ordering::AcqRel) {
            return;
        }
        if let Some((round, at)) = &self.of {
            locked(&round.woken).push(*at);
            let caller = locked(&round.caller).clone();
            if let Some(caller) = caller {
                caller.wake();
            }
        }
    }
}

/// A spot and its waker, and how many hold that.
pub(super) struct Watched {
    spot: Arc<Spot>,
    waker: Waker,
    /// Holds its place in the count while somebody else keeps the waker.
    stranger: Option<Stranger>,
}

struct Stranger(Arc<Awaited>);

impl Drop for Stranger {
    fn drop(&mut self) {
        self.0.strangers.fetch_sub(1, Ordering::Relaxed);
    }
}

impl Watched {
    /// Runs the code of a function at its root.
    pub fn run<T>(&self, awaited: &Arc<Awaited>, code: impl FnOnce(&mut Context<'_>) -> T) -> T {
        self.spot.is_woken.store(false, Ordering::Release);
        let here = Here {
            awaited: awaited.clone(),
            spot: Arc::downgrade(&self.spot),
            waker: self.waker.clone(),
        };
        run_at(here, || code(&mut Context::from_waker(&self.waker)))
    }

    /// Polls a branch, in a function or in none.
    pub fn poll<T>(&mut self, code: impl FnOnce(&mut Context<'_>) -> T) -> T {
        self.stranger = None;
        let Some(Here { awaited, .. }) = here() else {
            self.spot.is_woken.store(false, Ordering::Release);
            return code(&mut Context::from_waker(&self.waker));
        };
        let gave = self.run(&awaited, code);
        if self.is_kept() {
            awaited.strangers.fetch_add(1, Ordering::Relaxed);
            self.stranger = Some(Stranger(awaited));
        }
        gave
    }

    pub fn is_woken(&self) -> bool {
        self.spot.is_woken.load(Ordering::Acquire)
    }

    /// Whether somebody else keeps its waker: of its own there are the spot
    /// and the waker.
    pub fn is_kept(&self) -> bool {
        Arc::strong_count(&self.spot) > 2
    }
}

/// Who polls a future, to be woken once there is more for it.
#[derive(Clone)]
pub(super) enum Caller {
    Spot(Weak<Spot>),
    Other(Waker),
}

impl Caller {
    pub fn of(cx: &Context<'_>) -> Self {
        match here() {
            Some(here) if cx.waker().will_wake(&here.waker) => Self::Spot(here.spot),
            Some(here) => {
                here.awaited.is_nested.store(true, Ordering::Relaxed);
                Self::Other(cx.waker().clone())
            }
            None => Self::Other(cx.waker().clone()),
        }
    }

    /// A waker of somebody else's is their code, and may poll or drop a step
    /// at once: call it with nothing locked.
    pub fn wake(self) {
        match self {
            Self::Spot(spot) => {
                if let Some(spot) = spot.upgrade() {
                    spot.wake();
                }
            }
            Self::Other(waker) => waker.wake(),
        }
    }
}

/// The branches of a group that were woken.
#[derive(Default)]
pub(super) struct Round {
    woken: Mutex<Vec<usize>>,
    caller: Mutex<Option<Caller>>,
}

impl Round {
    /// A spot for the branch at this place, which is to be polled first.
    pub fn spot(self: &Arc<Self>, at: usize) -> Watched {
        let spot = Spot::watched(Some((self.clone(), at)));
        spot.spot.is_woken.store(true, Ordering::Release);
        locked(&self.woken).push(at);
        spot
    }

    /// Whom to wake when a branch is.
    pub fn is_called_by(&self, cx: &Context<'_>) {
        let caller = Caller::of(cx);
        let _before = locked(&self.caller).replace(caller);
    }

    /// Those woken since the last time, in the order the branches are in.
    pub fn take(&self) -> Vec<usize> {
        let mut woken = std::mem::take(&mut *locked(&self.woken));
        woken.sort_unstable();
        woken
    }
}
