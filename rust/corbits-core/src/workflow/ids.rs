//! The ids a function's steps have by the names they are given: the name's
//! own, or that of the name with the first number at its end that makes an id
//! no step has. A step has its id once the function waits.
//!
//! What id one would have is asked before that too, of a step this code cannot
//! make: the log may hold it. The steps begun since the function last waited
//! are counted for it once, and not again at each such step, so a function
//! that asks for a thousand of them costs a thousand times as much as one.

use std::collections::HashMap;

use super::format::{id, step_name};
use crate::event::Id;

fn numbered(name: &str, number: u64) -> Id {
    #[cfg(test)]
    tests::MADE.set(tests::MADE.get() + 1);
    id(&match number {
        1 => step_name(name),
        nth => step_name(&format!("{name}-{nth}")),
    })
}

#[derive(Default)]
pub(super) struct Ids {
    /// The last number each name was given, or that others are known to have.
    numbers: HashMap<String, u64>,
    /// The place of each step among all the function asked for.
    at: HashMap<Id, usize>,
    counted: Counted,
}

/// How the ids would be given, were the function to wait now.
#[derive(Default)]
struct Counted {
    /// The place after that of the last step counted.
    until: usize,
    names: HashMap<String, Name>,
    /// The name each id is taken by.
    taken: HashMap<Id, String>,
}

/// The steps of one name that are counted. Which of them has which id does not
/// matter, only how many there are.
#[derive(Default)]
struct Name {
    /// The first ids of the name that no step has, by their numbers.
    free: Vec<(u64, Id)>,
    /// How many of those are taken, by this name or another.
    taken: usize,
    /// It and another name want the same id, so who came first matters.
    is_contended: bool,
}

impl Ids {
    pub fn at(&self, id: &str) -> Option<usize> {
        self.at.get(id).copied()
    }

    /// The first id of the name after this number that no step has.
    fn free_after(&self, name: &str, mut number: u64) -> (u64, Id) {
        loop {
            number += 1;
            let id = numbered(name, number);
            if !self.at.contains_key(&id) {
                return (number, id);
            }
        }
    }

    fn last_number(&self, name: &str) -> u64 {
        self.numbers.get(name).copied().unwrap_or_default()
    }

    /// Gives the step at this place its id.
    pub fn give(&mut self, name: &str, place: usize) -> Id {
        let (number, id) = self.free_after(name, self.last_number(name));
        self.numbers.insert(name.into(), number);
        self.at.insert(id.clone(), place);
        self.counted = Counted::default();
        id
    }

    /// The id a step of this name would have, begun after those counted.
    pub fn next(&mut self, name: &str) -> Id {
        loop {
            let of = self.counted.names.get(name);
            let nth = of.map_or(0, |of| of.taken);
            let next = of.and_then(|of| of.free.get(nth)).map(|(_, id)| id.clone());
            let id = next.unwrap_or_else(|| self.look_on(name));
            let Some(other) = self.counted.taken.get(&id).cloned() else {
                return id;
            };
            // A step of another name has it, and will have it: it is passed
            // over for good.
            for name in [name, &*other] {
                let of = self.counted.names.entry(name.into()).or_default();
                of.is_contended = true;
            }
            self.counted.name(name).taken += 1;
        }
    }

    /// Finds the name's next free id beyond those found.
    fn look_on(&mut self, name: &str) -> Id {
        let of = self.counted.names.get(name);
        let last = of.and_then(|of| of.free.last()).map(|(number, _)| *number);
        let from = last.unwrap_or_else(|| self.last_number(name));
        let (number, id) = self.free_after(name, from);
        if last.is_none() && number > from + 1 {
            // Those between are never free again.
            self.numbers.insert(name.into(), number - 1);
        }
        self.counted.name(name).free.push((number, id.clone()));
        id
    }

    /// The place from which on no step is counted.
    pub fn counted_until(&self) -> usize {
        self.counted.until
    }

    /// Counts the step at this place, the first beyond those counted: `None`
    /// is one already let go, which has no id.
    pub fn count(&mut self, name: Option<&str>, place: usize) {
        self.counted.until = place + 1;
        if let Some(name) = name {
            let id = self.next(name);
            self.counted.name(name).taken += 1;
            self.counted.taken.insert(id, name.into());
        }
    }

    /// The step at this place was let go before it had an id: those of its
    /// name after it have the id of the one before them each, and the last id
    /// is free.
    pub fn let_go(&mut self, name: &str, place: usize) {
        if place >= self.counted.until {
            return;
        }
        match self.counted.names.get_mut(name) {
            Some(of) if !of.is_contended && of.taken > 0 => {
                of.taken -= 1;
                self.counted.taken.remove(&of.free[of.taken].1);
            }
            _ => self.counted = Counted::default(),
        }
    }
}

impl Counted {
    fn name(&mut self, name: &str) -> &mut Name {
        self.names.entry(name.into()).or_default()
    }
}

#[cfg(test)]
mod tests {
    use std::cell::Cell;

    use futures_util::future::join_all;

    use super::*;
    use crate::director::{Cause, Director};
    use crate::testing::TestRun;
    use crate::workflow::{race, Either, NOT_CARRIED};
    use crate::{Agent, Command, DirectorName, Failure, Flow, Workflow};

    thread_local! {
        /// How many ids were made.
        pub static MADE: Cell<usize> = const { Cell::new(0) };
    }

    const KID: DirectorName<usize> = DirectorName::new("kid");

    /// How many ids are made, and what is decided, as the function of the run
    /// is run again from its start.
    fn made(workflow: &Workflow, run: &TestRun) -> (usize, Vec<Command>) {
        let at = run.state().status.started_at.clone().unwrap();
        workflow.forget_runs();
        MADE.set(0);
        let decided = workflow.decide(run.state(), &Cause::Started { at });
        (MADE.get(), decided.unwrap())
    }

    #[test]
    fn steps_this_code_cannot_make_are_found_in_the_log_without_a_scan_each() {
        const MANY: usize = 300;
        async fn hands_on(flow: Flow, is_named: bool) -> Result<Vec<String>, Failure> {
            let kids = (0..MANY).map(|n| {
                let kid = flow.child(KID, &n);
                if is_named {
                    kid.named(format!("kid-{n}"))
                } else {
                    kid
                }
            });
            join_all(kids).await.into_iter().collect()
        }
        let without = Workflow::new("t", "1", hands_on);
        for is_named in [false, true] {
            let held = without.clone().child(Agent::new("kid"));
            let run = TestRun::start(held, is_named);
            assert_eq!(run.state().steps.len(), MANY);
            let (made, decided) = made(&without, &run);
            assert!(decided.is_empty(), "{decided:?}");
            assert!(made <= 4 * MANY, "{made}");
        }
    }

    #[test]
    fn steps_refused_while_others_are_let_go_cost_no_scan_each() {
        const MANY: usize = 300;
        async fn lets_go(flow: Flow, (): ()) -> Result<(), Failure> {
            flow.message().await?;
            let mut waits: Vec<_> = (0..MANY).map(|_| Some(flow.message())).collect();
            for wait in &mut waits {
                let begun = race(wait.as_mut().unwrap(), async {}).await;
                assert!(matches!(begun, Either::Right(())));
            }
            for wait in &mut waits {
                *wait = None;
                let refused = flow.child(KID, &1).await.unwrap_err();
                assert_eq!(refused.code(), Some(NOT_CARRIED));
            }
            flow.message().await.map(drop)
        }
        let lets_go = Workflow::new("t", "1", lets_go);
        let mut run = TestRun::start(lets_go.clone(), ());
        run.send("go");
        assert_eq!(run.state().steps.len(), 2);
        let (made, _) = made(&lets_go, &run);
        assert!(made <= 4 * MANY, "{made}");
    }

    /// A choice below `most`, made of the one before.
    fn chosen(last: &mut u64, most: u64) -> u64 {
        *last = last.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(7);
        (*last >> 33) % most
    }

    /// What the id would be by the rule's own words: each step begun and still
    /// wanted is given its own, in the order begun, and then this one.
    fn by_the_rule(given: &[(&'static str, usize)], begun: &[(&str, bool)], name: &str) -> Id {
        let mut ids = Ids::default();
        for (name, place) in given {
            ids.give(name, *place);
        }
        for (name, _) in begun.iter().filter(|(_, is_wanted)| *is_wanted) {
            ids.give(name, 0);
        }
        ids.give(name, 0)
    }

    #[test]
    fn an_id_asked_for_early_is_the_one_a_step_then_has() {
        // Among them names that want each other's ids.
        let names = ["a", "a-2", "a-3", "a-2-2", "b", "b c", "b c-2", "undo-a"];
        for seed in 0..300 {
            let mut last = seed;
            let mut ids = Ids::default();
            let mut given = Vec::new();
            let mut place = 0;
            for _ in 0..4 {
                // The steps begun since the last wait: from which place on.
                let first = place;
                let mut begun: Vec<(&str, bool)> = Vec::new();
                for _ in 0..12 {
                    let name = names[usize::try_from(chosen(&mut last, 8)).unwrap()];
                    match chosen(&mut last, 5) {
                        0 | 1 => {
                            begun.push((name, true));
                            place += 1;
                        }
                        2 if !begun.is_empty() => {
                            let len = begun.len() as u64;
                            let at = usize::try_from(chosen(&mut last, len)).unwrap();
                            if std::mem::take(&mut begun[at].1) {
                                ids.let_go(begun[at].0, first + at);
                            }
                        }
                        _ => {
                            let from = ids.counted_until().saturating_sub(first);
                            for (at, (name, is_wanted)) in begun.iter().enumerate().skip(from) {
                                ids.count(is_wanted.then_some(*name), first + at);
                            }
                            let expected = by_the_rule(&given, &begun, name);
                            assert_eq!(ids.next(name), expected, "seed {seed}: {begun:?}");
                        }
                    }
                }
                for (at, (name, is_wanted)) in begun.into_iter().enumerate() {
                    if is_wanted {
                        ids.give(name, first + at);
                        given.push((name, first + at));
                    }
                }
            }
        }
    }
}
