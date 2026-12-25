//! What a document that is a workflow may still not mean.

use crate::check::at_step;
use crate::flow::Flow;
use crate::presence::{absent, Presence};
use crate::problem::Problem;
use crate::selector::{step_field, Selector};
use crate::step::Step;

/// Each step that is left out with another, though nothing it reads is, and
/// each value the output needs and a skip leaves out.
///
/// `defaulted` says which step reads the one it comes after for want of an
/// input of its own: it was written to come after, not to read.
pub(crate) fn notes(flow: &Flow, defaulted: &dyn Fn(&str) -> bool) -> Vec<Problem> {
    let presence = Presence::new(flow);
    let mut notes = Vec::new();
    for (id, step) in &flow.steps {
        let mut only = step.after_only();
        if defaulted(id) {
            only = step.after.iter().map(String::as_str).collect();
        }
        // After several, a step runs once any of them has.
        let [dep] = only[..] else { continue };
        let when = step.when.as_ref();
        let same = when.is_some() && flow.step(dep).and_then(|dep| dep.when.as_ref()) == when;
        if same || !flow.sources(id).is_empty() {
            continue;
        }
        let Some(why) = presence.skipped(dep) else {
            continue;
        };
        // One that comes before what may be skipped cannot wait on this one.
        let sure = presence.before(dep);
        let sure = sure.into_iter().find(|id| presence.always(id));
        let mend = sure.map(|sure| {
            format!("; to run it either way, name one that always runs too: \"after\": [{sure:?}, {dep:?}], and say its input")
        });
        let mend = mend.unwrap_or_else(|| {
            "; to run it either way, name a step that always runs in its after too".into()
        });
        // That alone would not do: it is skipped for what it lacks too.
        let read = lacks(step, &presence)
            .into_iter()
            .find(|(other, _, _)| other != dep);
        let read = read.map(|(other, path, why)| {
            format!("; it reads {path} too, and {other} may be skipped ({why}): read it inside firstOf, with what to read instead")
        });
        let read = read.unwrap_or_default();
        let why = format!("step {id}: is skipped when {dep} is ({why}){mend}{read}");
        notes.push(Problem::new(
            "skipped-with",
            format!("{}/after", at_step(id)),
            why,
        ));
    }
    let Some(output) = &flow.output else {
        return notes;
    };
    let lacks = absent(output, &|id| presence.always(id));
    let required = output.required();
    for path in lacks.into_iter().filter(|path| required.contains(path)) {
        let step = step_field(path).map(|(id, _)| id);
        let Some(why) = step.and_then(|id| presence.skipped(&id)) else {
            continue;
        };
        let why = format!("its output: {path} has no value in a run that skips it ({why}), and such a run fails with invalid-output; read it inside firstOf if it is to complete");
        notes.push(Problem::new("output-skipped", "/output", why));
    }
    notes
}

/// What `step` must read and a skip leaves out: the step it is of, the path,
/// and why that is skipped.
fn lacks<'a>(step: &'a Step, presence: &Presence<'_>) -> Vec<(String, &'a str, String)> {
    let paths = step.selectors().into_iter().flat_map(Selector::required);
    let lost = paths.filter_map(|path| {
        let (other, _) = step_field(path)?;
        let why = presence.skipped(&other)?;
        Some((other, path, why))
    });
    lost.collect()
}
