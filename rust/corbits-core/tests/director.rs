//! Directors written by hand, and the draft they write with, where they could go
//! wrong.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use corbits_core::event::port::InferenceIssued;
use corbits_core::event::shapes::InferenceSourceRef;
use corbits_core::modules::{EventName, InputName, Module, ModuleOf, OpName, StateName};
use corbits_core::testing::TestRun;
use corbits_core::{
    Agent, Cause, Command, Director, DirectorError, DirectorFn, Draft, Failure, Gate, LocalRuntime,
    On, RunState, Shaped, StepName, Tool, ToolName,
};
use serde::{Deserialize, Serialize};

/// A director with others it may spawn.
#[derive(Clone)]
struct Holding<D>(D, [Arc<dyn Director>; 1]);

impl<D: Director> Director for Holding<D> {
    fn director_ref(&self) -> &str {
        self.0.director_ref()
    }
    fn hash(&self) -> &str {
        self.0.hash()
    }
    fn directors(&self) -> &[Arc<dyn Director>] {
        &self.1
    }
    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        self.0.decide(state, cause)
    }
}

macro_rules! director {
    ($name:ident, $id:literal, |$run:ident| $body:block) => {
        #[derive(Clone)]
        struct $name;
        impl Director for $name {
            fn director_ref(&self) -> &'static str { $id }
            fn hash(&self) -> &'static str { "1" }
            fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
                #[allow(unused_mut)]
                let mut $run = Draft::new(state, cause);
                $body
                $run.finish()
            }
        }
    };
}

#[derive(Serialize, Deserialize, Shaped)]
struct N {
    n: i64,
}

director!(BadId, "bad-id", |run| {
    run.open_gate(Gate::approval("two words"));
});

#[test]
fn an_id_that_is_none_fails_the_run_by_its_name() {
    let error = TestRun::start(BadId, ()).report().error.unwrap();
    assert_eq!(error.code(), Some("director-error"));
    assert!(error.message.contains(r#"gate "two words""#), "{error}");
}

director!(Impure, "impure", |run| {
    static ASKED: AtomicUsize = AtomicUsize::new(0);
    run.complete(ASKED.fetch_add(1, Ordering::Relaxed));
});

#[test]
#[should_panic(expected = "is not deterministic")]
fn a_director_that_answers_two_ways_panics_its_test() {
    TestRun::start(Impure, ());
}

director!(Twice, "twice", |run| {
    run.complete(1);
    run.complete(2);
});

/// Answers these commands, whatever it is asked.
#[derive(Clone)]
struct Raw(Vec<Command>);

impl Director for Raw {
    fn director_ref(&self) -> &'static str {
        "raw"
    }
    fn hash(&self) -> &'static str {
        "1"
    }
    fn decide(&self, _: &RunState, _: &Cause) -> Result<Vec<Command>, DirectorError> {
        Ok(self.0.clone())
    }
}

#[test]
fn what_the_executor_refuses_the_test_run_refuses() {
    let end = || Command::Complete { output: None };
    let raw = Raw(vec![end(), end()]);
    let error = TestRun::start(raw, ()).report().error.unwrap();
    assert_eq!(error.code(), Some("invalid-commands"));
    let error = TestRun::start(Twice, ()).report().error.unwrap();
    assert!(
        error.message.contains("after the end of the run"),
        "{error}"
    );
}

const BOXED: ToolName<N, ()> = ToolName::new("boxed");
const PLAIN: ToolName<N, i64> = ToolName::new("plain");
const SEEN: StepName<Vec<i64>> = StepName::new("seen");

director!(Loops, "loops", |run| {
    match run.on() {
        On::Started => {
            run.call_tool(PLAIN, &N { n: 2 });
            run.call_tool(PLAIN, &N { n: 3 });
        }
        On::ToolReply("plain", reply) => {
            let n = reply.read(PLAIN)?;
            if n < 10 {
                run.call_tool(PLAIN, &N { n: n * 10 });
            } else if run.kept(SEEN).is_err() {
                run.keep(SEEN, &vec![n]);
            } else {
                let mut seen = run.kept(SEEN)?;
                seen.push(n);
                run.complete(seen);
            }
        }
        _ => {}
    }
});

#[test]
fn a_tool_is_called_again_and_twice_at_once() {
    let mut run = TestRun::start_beside([PLAIN.as_str()], Loops, ());
    for n in [2, 3, 20, 30] {
        run.tool_replies(PLAIN, n);
    }
    assert_eq!(run.output(), Ok(vec![20, 30]));
}

director!(Boxed, "boxed", |run| {
    match run.on() {
        On::Started => run.call_tool(BOXED, &N { n: 1 }),
        On::ToolReply(_, reply) => reply.read(BOXED)?,
        _ => {}
    }
});

director!(Quotes, "quotes", |run| {
    match run.on() {
        On::Started => run.call_tool(PLAIN, &N { n: 1 }),
        On::ToolReply(_, reply) => {
            let n = reply.read(PLAIN)?;
            run.start_child("kid", &Agent::new("kid"), n);
        }
        On::ChildReply(_, reply) => run.complete(reply.read::<N>()?),
        _ => {}
    }
});

#[test]
fn json_in_a_fence_is_read_as_a_workflow_reads_it() {
    let quotes = Holding(Quotes, [Arc::new(Agent::new("kid"))]);
    let mut run = TestRun::start_beside([PLAIN.as_str()], quotes, ());
    let fenced = ToolName::<N, String>::new("plain");
    run.tool_replies(fenced, "```5```".into());
    run.child_replies("kid", "```json\n{ \"n\": 7 }\n```");
    assert_eq!(run.output::<N>().unwrap().n, 7);
}

async fn refuses(_: N) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    Err(Failure::new("mine", "said so").into())
}

macro_rules! carrying {
    ($director:expr, $tool:expr) => {{
        #[derive(Clone)]
        struct With<D>(D, [Tool; 1]);
        impl<D: Director> Director for With<D> {
            fn director_ref(&self) -> &str {
                self.0.director_ref()
            }
            fn hash(&self) -> &str {
                self.0.hash()
            }
            fn tools(&self) -> &[Tool] {
                &self.1
            }
            fn decide(
                &self,
                state: &RunState,
                cause: &Cause,
            ) -> Result<Vec<Command>, DirectorError> {
                self.0.decide(state, cause)
            }
        }
        With($director, [$tool])
    }};
}

#[tokio::test]
async fn a_tools_own_failure_ends_the_run_with_its_code() {
    let runtime = LocalRuntime::builder().build().unwrap();
    let director = carrying!(Boxed, Tool::new(BOXED, "", refuses));
    let run = runtime.start(&director, ()).await.unwrap();
    let why = run.output::<()>().await.unwrap_err();
    assert_eq!(why.code(), Some("mine"), "{why}");
    assert_eq!(why.to_string(), "the run failed: mine: said so");
}

#[test]
fn a_number_a_log_would_round_is_refused() {
    director!(Big, "big", |run| {
        run.complete(u64::MAX);
    });
    let why = TestRun::start(Big, ()).output::<u64>().unwrap_err();
    assert!(why.message.contains("past 2^53"), "{why}");
}

#[derive(Default, Serialize, Deserialize)]
struct Tally {
    sum: i64,
}
const TALLY: StateName<Tally> = StateName::new("tally");
const ADDED: EventName<N> = EventName::new("tally", "added");
const ASKED: InputName<N> = InputName::new("tally", "asked");
const DOUBLE: OpName<N, N> = OpName::new("tally", "double");

#[derive(Clone)]
struct Tallies(Vec<Arc<dyn Module>>);

impl Director for Tallies {
    fn director_ref(&self) -> &'static str {
        "tallies"
    }
    fn hash(&self) -> &'static str {
        "1"
    }
    fn modules(&self) -> &[Arc<dyn Module>] {
        &self.0
    }
    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        let mut run = Draft::new(state, cause).with_modules(&self.0);
        match run.on() {
            On::Started => {
                run.record(ADDED, &N { n: 1 });
                let n = run.module_state(TALLY)?.sum * 4;
                run.call_op_once("once", DOUBLE, &N { n });
            }
            On::OpReply(reply) if reply.is(DOUBLE) => {
                let N { n } = reply.read(DOUBLE)?;
                run.complete(n + run.state().module_state(TALLY)?.sum);
            }
            On::ModuleInput(input) if input.is(ASKED) => run.record(ADDED, &input.read(ASKED)?),
            _ => {}
        }
        run.finish()
    }
}

fn tallies() -> Tallies {
    let tally = ModuleOf::new(TALLY, 1)
        .event(ADDED, |tally, N { n }| tally.sum += n)
        .input(ASKED, |_, _| {})
        .op(DOUBLE, |_, _| {});
    Tallies(vec![tally.build().unwrap()])
}

#[test]
fn a_typed_module_is_recorded_called_and_read() {
    let mut run = TestRun::start(tallies(), ());
    run.op_replies(DOUBLE, N { n: 8 });
    assert_eq!(run.output(), Ok(9));
}

/// What the log then folds to is what the draft had.
#[test]
fn what_is_recorded_is_in_the_modules_state_at_once() {
    let count = DirectorFn::new("test/count", "1", |run| {
        if matches!(run.on(), On::Started) {
            assert_eq!(run.module_state(TALLY)?.sum, 0);
            run.record(ADDED, &N { n: 2 });
            run.record(ADDED, &N { n: 3 });
            run.complete(run.module_state(TALLY)?.sum);
        }
        Ok(())
    });
    let run = TestRun::start(count.module(tallies().0[0].clone()), ());
    assert_eq!(run.output(), Ok(5));
    assert_eq!(run.state().module_state(TALLY).unwrap().sum, 5);
}

/// The draft reads the module's own failure as the decision's.
#[test]
fn a_module_that_fails_on_what_is_recorded_fails_the_decision() {
    let module = ModuleOf::new(TALLY, 1)
        .event(ADDED, |_, _| panic!("no more"))
        .build()
        .unwrap();
    let count = DirectorFn::new("test/count", "1", |run| {
        run.record(ADDED, &N { n: 2 });
        run.complete(1);
        Ok(())
    });
    let run = TestRun::start(count.module(module), ());
    let why = run.output::<u32>().unwrap_err().message;
    assert!(why.contains("tally") && why.contains("no more"), "{why}");
}

#[test]
fn a_reply_is_read_as_a_type() {
    let ask = || InferenceIssued::new(InferenceSourceRef::new("model".into()), Vec::new());
    let asks = move |run: &mut Draft<'_>| {
        match run.on() {
            On::Started => run.infer(ask()),
            On::ModelReply(reply) => match reply?.read::<N>() {
                Ok(N { n }) => run.complete(n),
                Err(why) => run.fail(why),
            },
            _ => {}
        }
        Ok(())
    };
    let asks = DirectorFn::new("test/asks", "1", asks);
    let mut run = TestRun::start(asks.clone(), ());
    run.model_replies("```json\n{ \"n\": 3 }\n```");
    assert_eq!(run.output(), Ok(3));
    let mut run = TestRun::start(asks, ());
    run.model_replies("three");
    let why = run.output::<u32>().unwrap_err();
    assert_eq!(why.code(), Some("unexpected-output"));
    assert!(why.message.contains("the model's reply"), "{why:?}");
}

#[test]
fn a_modules_input_is_decided_on() {
    let mut run = TestRun::start(tallies(), ());
    run.send_input(ASKED, &N { n: 5 });
    run.op_replies(DOUBLE, N { n: 8 });
    assert_eq!(run.output(), Ok(14));
}
