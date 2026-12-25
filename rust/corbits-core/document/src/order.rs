//! The order in which to ask about a document's steps, one by one.
//!
//! Nothing here or in what follows calls itself from a step to the step
//! before: a stranger's document may be a chain longer than a thread's stack
//! is deep, and a stack that overflows takes the whole process with it.

use std::collections::HashMap;

use crate::flow::Flow;
use crate::step::Step;

/// A flow's steps by their ids, for questions that are asked of every step.
pub(crate) struct ById<'a> {
    steps: HashMap<&'a str, &'a Step>,
    sources: HashMap<&'a str, Vec<&'a str>>,
}

impl<'a> ById<'a> {
    pub(crate) fn new(flow: &'a Flow) -> Self {
        let steps: HashMap<&str, &Step> = flow.steps.iter().map(|(id, one)| (&**id, one)).collect();
        let mut sources: HashMap<&str, Vec<&str>> = HashMap::new();
        for id in flow.ids() {
            if let Some(to) = steps[id].route() {
                sources.entry(to).or_default().push(id);
            }
        }
        Self { steps, sources }
    }

    pub(crate) fn step(&self, id: &str) -> Option<&'a Step> {
        self.steps.get(id).copied()
    }

    /// The steps that route their failure to `id`, by id.
    pub(crate) fn sources(&self, id: &str) -> &[&'a str] {
        self.sources.get(id).map_or(&[], Vec::as_slice)
    }
}

/// Every step, each after all it waits on: those it comes after and those
/// whose failure it handles.
///
/// # Errors
///
/// With the steps that wait on each other in a cycle, the first one again at
/// the end.
pub(crate) fn order<'a>(flow: &'a Flow, by_id: &ById<'a>) -> Result<Vec<&'a str>, Vec<&'a str>> {
    let waits_on = |id: &str| {
        let after = by_id.step(id).map_or(&[][..], |step| &step.after);
        let sources = by_id.sources(id).iter().copied();
        let all: Vec<&str> = after.iter().map(String::as_str).chain(sources).collect();
        all.into_iter()
    };

    let mut done = Vec::new();
    // Whether each step that was met is done.
    let mut met: HashMap<&str, bool> = HashMap::new();
    for (id, _) in &flow.steps {
        // The steps from this one down to the one that is looked at, each
        // with what it waits on that was not looked at yet.
        let mut open = Vec::new();
        if !met.contains_key(&**id) {
            met.insert(id, false);
            open.push((&**id, waits_on(id)));
        }
        while let Some((id, rest)) = open.last_mut() {
            let id = *id;
            let Some(next) = rest.next() else {
                met.insert(id, true);
                done.push(id);
                open.pop();
                continue;
            };
            match met.get(next) {
                Some(true) => {}
                Some(false) => {
                    let cycle = open.iter().map(|(id, _)| *id);
                    let cycle = cycle.skip_while(|id| *id != next);
                    return Err(cycle.chain([next]).collect());
                }
                None => {
                    met.insert(next, false);
                    open.push((next, waits_on(next)));
                }
            }
        }
    }
    Ok(done)
}
