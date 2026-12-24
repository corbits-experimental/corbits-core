//! Random workflows, and random worlds they run in. A seed makes a program
//! of every kind of step, in every way an author may drive a future: in
//! turn, at once, raced, held, never polled, let go. Another leads its run:
//! what it waits for is answered, failed, timed out, stopped or cancelled in
//! an order nobody chose, under code that is wrong for a while, or in a
//! process that dies.

use std::collections::{BTreeMap, BTreeSet};
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::Poll;
use std::time::Duration;

use corbits_core::event::input::ChildStatus;
use corbits_core::event::{Decision, Event, Input, InputId, Payload};
use corbits_core::modules::{reduce_with, InputName, Module, ModuleOf, OpName, StateName};
use corbits_core::refs::ref_value;
use corbits_core::state::StepPhase;
use corbits_core::testing::{crash, say, DiesAt, ScriptedBy, TestRun};
use corbits_core::workflow::{
    at_most, is_parked_at, race, try_at_most, Either, Reading, Step, CHANGED, NOT_CARRIED,
};
use corbits_core::{
    Agent, Cause, Command, Director, DirectorError, DirectorFn, DirectorName, Failure, Flow, Gate,
    GateAnswer, LocalRuntime, On, Run, RunReport, RunState, RunStatus, RuntimeError, Shape,
    SignalName, Tool, ToolName, ToolUse, Workflow,
};
use futures_util::stream::{FuturesUnordered, StreamExt};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};

type Do = ToolName<Value, String>;
/// A call that may be made again.
const DO: Do = ToolName::new("do");
/// One that may not.
const ONCE: Do = ToolName::new("once");
const UNDO: Do = ToolName::new("undo");
const KID: DirectorName<Value> = DirectorName::new("kid");
const GO: SignalName = SignalName::new("go");
const TALLY: StateName<Value> = StateName::new("tally");
const ADD: OpName<Value, Value> = OpName::new("tally", "add");
const TOLD: InputName<Value> = InputName::new("tally", "told");
/// How the label of a leaf begins that the function undoes itself.
const BY_HAND: &str = "h";
const MINUTE: Duration = Duration::from_secs(60);
/// splitmix64
#[derive(Clone)]
struct Dice(u64);

impl Dice {
    fn below(&mut self, most: u64) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let z = (self.0 ^ (self.0 >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        let z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        (z ^ (z >> 31)) % most
    }

    fn one_in(&mut self, most: u64) -> bool {
        self.below(most) == 0
    }

    fn pick(&mut self, len: usize) -> usize {
        usize::try_from(self.below(len as u64)).unwrap()
    }

    fn minutes(&mut self, most: u64) -> Duration {
        MINUTE * u32::try_from(1 + self.below(most)).unwrap()
    }
}

// --- Programs ---

#[derive(Clone, Copy, Debug)]
enum Asks {
    Do,
    Once,
    Op,
    Kid,
    Model,
    Person,
    Go,
    Message,
    Told,
    Sleep,
    Now,
}

#[derive(Debug)]
enum Named {
    /// For what it calls, as many others are.
    Not,
    /// All of them alike.
    Alike,
    /// By words that are no id.
    Awkwardly,
    /// By what the last step gave.
    ByData,
}

#[derive(Debug)]
struct Leaf {
    asks: Asks,
    /// Of this one alone: an undo is named for it.
    label: String,
    named: Named,
    tries: u32,
    limit: Option<Duration>,
    undone: Option<UndoneBy>,
    /// The function undoes it itself, whatever became of it.
    by_hand: bool,
}

#[derive(Clone, Copy, Debug)]
enum UndoneBy {
    Tool,
    /// Given what the step gave.
    ToolGiven,
    Op,
}

#[derive(Debug)]
enum Plan {
    Leaf(Leaf),
    /// One after another, up to the first failure.
    InTurn(Vec<Plan>),
    /// Whatever it gives is well.
    Lenient(Box<Plan>),
    AtMost(usize, Vec<Plan>),
    TryAtMost(usize, Vec<Plan>),
    /// Driven by wakers of its own; the rest is dropped after the first so
    /// many.
    Unordered(usize, Vec<Plan>),
    Race(Box<Plan>, Box<Plan>),
    Select(Box<[Plan; 3]>),
    Within(Duration, Box<Plan>),
    /// The first is begun, the second done, and then the first awaited, or
    /// dropped.
    Held(Box<Plan>, Box<Plan>, bool),
    /// The first is made and never polled.
    Idle(Box<Plan>, Box<Plan>),
    /// Polled once and dropped.
    Struck(Box<Plan>),
    /// Messages against ticks, so many in all.
    Actor(u32),
    Fails,
    Panics,
}

struct Author {
    dice: Dice,
    leaves: u64,
}

impl Author {
    fn leaf(&mut self) -> Plan {
        let dice = &mut self.dice;
        self.leaves += 1;
        let asks = match dice.below(20) {
            0..=4 => Asks::Do,
            5..=7 => Asks::Once,
            8 | 9 => Asks::Op,
            10 | 11 => Asks::Kid,
            12 => Asks::Model,
            13 => Asks::Person,
            14 => Asks::Go,
            15 | 16 => Asks::Message,
            17 => Asks::Told,
            18 => Asks::Sleep,
            _ => Asks::Now,
        };
        let waits = matches!(asks, Asks::Person | Asks::Go | Asks::Message | Asks::Told);
        let acts = matches!(asks, Asks::Do | Asks::Once | Asks::Op | Asks::Kid);
        let by_hand = acts && dice.one_in(5);
        Plan::Leaf(Leaf {
            asks,
            label: format!("{}{}", if by_hand { BY_HAND } else { "l" }, self.leaves),
            named: match dice.below(8) {
                0 => Named::Alike,
                1 => Named::Awkwardly,
                2 => Named::ByData,
                _ => Named::Not,
            },
            tries: u32::try_from(1 + dice.below(3)).unwrap(),
            limit: (waits || dice.one_in(3)).then(|| dice.minutes(9)),
            undone: (by_hand || acts && !dice.one_in(3)).then(|| match dice.below(5) {
                0 => UndoneBy::Op,
                1 | 2 => UndoneBy::ToolGiven,
                _ => UndoneBy::Tool,
            }),
            by_hand,
        })
    }

    fn some(&mut self, depth: u64) -> Vec<Plan> {
        (0..2 + self.dice.below(3))
            .map(|_| self.plan(depth))
            .collect()
    }

    fn boxed(&mut self, depth: u64) -> Box<Plan> {
        Box::new(self.plan(depth))
    }

    fn plan(&mut self, depth: u64) -> Plan {
        if depth == 0 || self.leaves > 16 {
            return self.leaf();
        }
        let depth = depth - 1;
        match self.dice.below(20) {
            0..=2 => Plan::InTurn(self.some(depth)),
            3 => Plan::Lenient(self.boxed(depth)),
            4 | 5 => Plan::AtMost(1 + self.dice.pick(3), self.some(depth)),
            6 => Plan::TryAtMost(1 + self.dice.pick(3), self.some(depth)),
            7 | 8 => Plan::Unordered(1 + self.dice.pick(4), self.some(depth)),
            9 | 10 => Plan::Race(self.boxed(depth), self.boxed(depth)),
            11 => Plan::Select(Box::new([(); 3].map(|()| self.plan(depth)))),
            12 | 13 => Plan::Within(self.dice.minutes(9), self.boxed(depth)),
            14 | 15 => {
                let awaited = !self.dice.one_in(3);
                Plan::Held(self.boxed(depth), self.boxed(depth), awaited)
            }
            16 => Plan::Idle(self.boxed(depth), self.boxed(depth)),
            17 => Plan::Struck(self.boxed(depth)),
            18 => Plan::Actor(u32::try_from(1 + self.dice.below(3)).unwrap()),
            _ => self.leaf(),
        }
    }

    fn program(seed: u64) -> Plan {
        let mut author = Self {
            dice: Dice(seed),
            leaves: 0,
        };
        let mut plans = author.some(3);
        plans = plans.into_iter().map(Box::new).map(Plan::Lenient).collect();
        plans.push(author.plan(3));
        match author.dice.below(8) {
            0..=2 => plans.push(Plan::Fails),
            3 => plans.push(Plan::Panics),
            _ => {}
        }
        Plan::InTurn(plans)
    }
}

/// What the function saw, which every replay must see again.
#[derive(Default)]
struct Seen {
    longest: Vec<String>,
    now: Vec<String>,
}

type Trace = Arc<Mutex<Seen>>;

fn begin_again(trace: &Trace) {
    let mut seen = trace.lock().unwrap();
    let last = std::mem::take(&mut seen.now);
    assert!(
        last.starts_with(&seen.longest),
        "the function saw {:?}, and then {last:?}",
        seen.longest
    );
    seen.longest = last;
}

type Gave = Result<String, Failure>;
type Going<'a> = Pin<Box<dyn Future<Output = Gave> + Send + 'a>>;

struct Reader<'a> {
    flow: &'a Flow,
    trace: Trace,
}

impl Reader<'_> {
    fn saw(&self, what: String) {
        self.trace.lock().unwrap().now.push(what);
    }

    fn dressed<O: Serialize + DeserializeOwned, K>(
        &self,
        leaf: &Leaf,
        step: Step<O, K>,
    ) -> Step<O, K> {
        let step = match leaf.named {
            Named::Not => step,
            Named::Alike => step.named("alike"),
            Named::Awkwardly => step.named(format!("https://{}/?a b", leaf.label)),
            Named::ByData => {
                let seen = self.trace.lock().unwrap();
                let last = seen.now.last().cloned().unwrap_or_default();
                step.named(format!("after {last}"))
            }
        };
        let step = step.retry(leaf.tries, MINUTE).unless(["refused"]);
        let step = match leaf.tries {
            3 => step.longest(MINUTE + MINUTE / 2),
            _ => step,
        };
        let step = match leaf.limit {
            Some(limit) => step.timeout(limit),
            None => step,
        };
        let mut with = json!({ "undo": leaf.label });
        let tool = |with: &Value| self.flow.call_tool(UNDO, with).retry(9, MINUTE);
        match leaf.undone {
            None => step,
            Some(UndoneBy::Tool) => step.undo(|_| tool(&with)),
            Some(UndoneBy::ToolGiven) => step.undo(|gave| {
                with["gave"] = json!(gave);
                tool(&with)
            }),
            Some(UndoneBy::Op) => step.undo(|_| self.flow.call_op(ADD, &with).retry(9, MINUTE)),
        }
    }

    /// Awaits an act of this leaf's, and takes it back at once where the
    /// function does that itself.
    async fn act<O: Serialize + DeserializeOwned>(
        &self,
        leaf: &Leaf,
        step: Step<O>,
    ) -> Result<O, Failure> {
        let mut step = self.dressed(leaf, step);
        let handle = step.handle();
        let gave = step.await;
        if leaf.by_hand {
            let undone = self.flow.undo(&handle).await;
            let undone = undone.map(drop).map_err(|why| why.code().map(String::from));
            self.saw(format!("{} is undone: {undone:?}", leaf.label));
        }
        gave
    }

    fn leaf<'a>(&'a self, leaf: &'a Leaf) -> Going<'a> {
        let with = json!({
            "of": leaf.label,
            "undoable": leaf.undone.is_some() && !leaf.by_hand,
            "limited": leaf.limit.is_some(),
        });
        let flow = self.flow;
        Box::pin(async move {
            let gave = match leaf.asks {
                Asks::Do => self.act(leaf, flow.call_tool(DO, &with).idempotent()).await,
                Asks::Once => self.act(leaf, flow.call_tool(ONCE, &with)).await,
                Asks::Kid => self.act(leaf, flow.child(KID, &with)).await,
                Asks::Op => {
                    let added = self.act(leaf, flow.call_op(ADD, &with)).await;
                    added.map(|added| added.to_string())
                }
                Asks::Model => {
                    let asked = flow.prompt("Think.", leaf.label.as_str());
                    self.dressed(leaf, asked).await
                }
                Asks::Person => {
                    let asked = self.dressed(leaf, flow.ask(Gate::approval("boss"))).await;
                    asked.map(|answer| answer.is_approved().to_string())
                }
                Asks::Go => {
                    let go = self.dressed(leaf, flow.signal(GO)).await;
                    go.map(|go| go.to_string())
                }
                Asks::Message => self.dressed(leaf, flow.message()).await,
                Asks::Told => {
                    let told = self.dressed(leaf, flow.receive(TOLD)).await;
                    told.map(|told| told.to_string())
                }
                Asks::Sleep => {
                    flow.sleep(leaf.limit.unwrap_or(MINUTE)).await;
                    Ok("slept".into())
                }
                Asks::Now => Ok(format!("{}", flow.now().await)),
            };
            let said = gave.as_ref().map_err(|why| why.code());
            self.saw(format!("{} {said:?}", leaf.label));
            gave
        })
    }

    fn all<'a>(&'a self, plans: &'a [Plan]) -> impl Iterator<Item = Going<'a>> {
        plans.iter().map(|plan| self.go(plan))
    }

    fn go<'a>(&'a self, plan: &'a Plan) -> Going<'a> {
        if let Plan::Leaf(leaf) = plan {
            return self.leaf(leaf);
        }
        Box::pin(async move {
            let gave = match plan {
                Plan::Leaf(_) => unreachable!("it went above"),
                Plan::InTurn(plans) => {
                    for plan in plans {
                        self.go(plan).await?;
                    }
                    Ok(String::new())
                }
                Plan::Lenient(plan) => {
                    let _ = self.go(plan).await;
                    Ok(String::new())
                }
                Plan::AtMost(most, plans) => {
                    let gave = at_most(*most, self.all(plans)).await;
                    gave.into_iter()
                        .collect::<Result<Vec<_>, _>>()
                        .map(|all| all.join(" "))
                }
                Plan::TryAtMost(most, plans) => {
                    let gave = try_at_most(*most, self.all(plans)).await;
                    gave.map(|all| all.join(" "))
                }
                Plan::Unordered(most, plans) => {
                    let all: FuturesUnordered<_> = self.all(plans).collect();
                    let gave = all.take(*most).collect::<Vec<_>>().await;
                    gave.into_iter().next().expect("one of them")
                }
                Plan::Race(a, b) => race(self.go(a), self.go(b)).await.into_inner(),
                Plan::Select(plans) => {
                    let [a, b, c] = &**plans;
                    tokio::select! {
                        biased;
                        gave = self.go(a) => gave,
                        gave = self.go(b) => gave,
                        gave = self.go(c) => gave,
                    }
                }
                Plan::Within(wait, plan) => {
                    let gave = self.flow.within(*wait, self.go(plan)).await;
                    gave.and_then(|gave| gave)
                }
                Plan::Held(first, second, awaited) => {
                    let mut first = self.go(first);
                    let once = std::future::poll_fn(|cx| Poll::Ready(first.as_mut().poll(cx)));
                    let once = once.await;
                    let _ = self.go(second).await;
                    match once {
                        Poll::Ready(gave) => gave,
                        Poll::Pending if *awaited => first.await,
                        Poll::Pending => Ok("dropped".into()),
                    }
                }
                Plan::Idle(first, second) => {
                    let first = self.go(first);
                    let gave = self.go(second).await;
                    drop(first);
                    gave
                }
                Plan::Struck(plan) => {
                    let struck = async { Ok("struck".into()) };
                    race(self.go(plan), struck).await.into_inner()
                }
                Plan::Actor(most) => {
                    let mut heard = String::new();
                    for _ in 0..*most {
                        let tick = self.flow.sleep(3 * MINUTE);
                        heard += &match race(self.flow.message(), tick).await {
                            Either::Left(said) => said?,
                            Either::Right(()) => ".".into(),
                        };
                    }
                    Ok(heard)
                }
                Plan::Fails => Err(Failure::new("fails", "as it is to")),
                // As a panic, but told to nobody.
                Plan::Panics => std::panic::resume_unwind(Box::new("as it is to")),
            };
            self.saw(format!("{:?}", gave.as_ref().map_err(|why| why.code())));
            gave
        })
    }
}

fn tally() -> Arc<dyn Module> {
    let tally = ModuleOf::new(TALLY, 1).op(ADD, |_, _| {});
    tally.input(TOLD, |_, _| {}).build().unwrap()
}

/// The program of a seed, which its run's input is, in code that has neither
/// the module nor the child it asks for.
fn bare(trace: &Trace) -> Workflow {
    let trace = trace.clone();
    let wander = move |flow: Flow, seed: u64| {
        let trace = trace.clone();
        begin_again(&trace);
        async move {
            let reader = Reader { flow: &flow, trace };
            let program = Author::program(seed);
            reader.go(&program).await
        }
    };
    Workflow::new("test/wander", "1", wander)
}

fn wanderer(trace: &Trace) -> Workflow {
    bare(trace).module(tally())
}

/// The log of a director that is a function of a draft: a timer and a gate
/// used twice, a signal that came early, and a child that is stopped.
pub fn drafted() -> Vec<Event> {
    let kid = Agent::new("kid");
    let held = kid.clone();
    let director = DirectorFn::new("test/drafted", "1", move |run| {
        match run.on() {
            On::Started => {
                run.set_timer("tick", MINUTE);
                run.start_child("a-kid", &kid, "go");
            }
            On::Timer("tick") if run.state().gates.is_empty() => {
                run.set_timer("tick", 5 * MINUTE);
                run.open_gate(Gate::approval("boss").expires_after(MINUTE));
            }
            On::Expired(gate) => {
                run.close_gate(gate);
                run.open_gate(Gate::approval("boss").expires_after(9 * MINUTE));
            }
            On::Answer(gate, _) => {
                run.close_gate(gate);
                run.await_signal(GO)?;
                run.clear_timer("tick");
                run.stop_child("a-kid");
            }
            On::ChildReply("a-kid", reply) => {
                run.complete(reply.read::<String>().unwrap_err());
            }
            _ => {}
        }
        Ok(())
    });
    let mut run = TestRun::start(director.child(held), ());
    run.signal(GO, 1);
    run.pass(2 * MINUTE);
    run.answer("boss", GateAnswer::approved());
    run.child_cancelled("a-kid");
    assert!(run.output::<Failure>().is_ok());
    run.events().to_vec()
}

// --- What must be so of any run ---

/// The steps as they began, each with what it asks for.
fn begun(events: &[Event]) -> Vec<(String, Value)> {
    let started = events.iter().filter_map(|event| match &event.payload {
        Payload::Decision(Decision::StepStarted(step)) if step.attempt.get() == 1 => {
            Some((step.step_id.to_string(), ref_value(&step.input)))
        }
        _ => None,
    });
    started
        .filter(|(_, asked)| asked["stop"].is_null())
        .collect()
}

/// The steps that had an effect or may have, among those with an undo: by
/// their labels, in the order they began.
fn to_undo(state: &RunState, events: &[Event]) -> Vec<String> {
    let doubtful = ["timeout", "interrupted", "aborted", "port-error"];
    let is_kids = |step: &str| {
        let mut kids = state.children.values();
        kids.any(|kid| kid.step_id.as_deref() == Some(step))
    };
    let doubted: BTreeSet<&str> = (events.iter())
        .filter_map(|event| match &event.payload {
            Payload::Decision(Decision::StepFailed(failed)) => {
                let code = failed.error.code().unwrap_or_default();
                let left = code == "not-undone" && is_kids(&failed.step_id);
                (left || doubtful.contains(&code)).then_some(&*failed.step_id)
            }
            _ => None,
        })
        .collect();
    let cut_off = |step: &str| {
        let mut kids = state.children.values();
        kids.any(|kid| {
            kid.step_id.as_deref() == Some(step)
                && kid.status == Some(ChildStatus::Cancelled)
                && !kid.cancel_requested
        })
    };
    let all = begun(events).into_iter().filter_map(|(step, asked)| {
        let asks = asks_with(&asked)?;
        let may = match state.step_phase(&step)? {
            StepPhase::Completed | StepPhase::Cancelled => true,
            StepPhase::Failed => doubted.contains(step.as_str()) || cut_off(&step),
            _ => false,
        };
        (asks["undoable"] == true && may).then(|| asks["of"].as_str().unwrap().to_string())
    });
    all.collect()
}

/// What the call, the op or the child of a step is given.
fn asks_with(record: &Value) -> Option<&Value> {
    let mut kinds = ["call", "op", "child"].into_iter();
    kinds.find_map(|kind| record[kind].get("with"))
}

fn undone(state: &RunState, events: &[Event]) -> Vec<String> {
    let undos = begun(events).into_iter().filter_map(|(step, asked)| {
        let done = state.step_phase(&step) == Some(StepPhase::Completed);
        let of = asks_with(&asked)?["undo"].as_str()?.to_string();
        (done && !of.starts_with(BY_HAND)).then_some(of)
    });
    undos.collect()
}

/// Each input of these went to the step that waited first: those taken are
/// the first that came.
fn taken_in_turn(state: &RunState, came: &[InputId], what: &str) {
    let steps = state.steps.values();
    let taken: BTreeSet<_> = steps.filter_map(|step| step.input_id.as_ref()).collect();
    let took: Vec<_> = came.iter().map(|id| taken.contains(id)).collect();
    let first = took.iter().filter(|took| **took).count();
    assert!(took[..first].iter().all(|took| *took), "{what}: {took:?}");
}

/// Panics when the run is one that no program may have.
fn judge(who: &str, may_be: &[&str], state: &RunState, events: &[Event]) {
    let error = state.status.error.as_ref();
    let code = error.and_then(Failure::code).unwrap_or_default();
    let told = format!("{who}: {:?} {error:?}", state.status.status);
    let ours = [
        "director-error",
        "invalid-",
        "not-a-step",
        "module-",
        NOT_CARRIED,
        CHANGED,
    ];
    let is_ours = ours.iter().any(|ours| code.starts_with(ours));
    assert!(!is_ours || may_be.contains(&code), "{told}");

    let mut came = BTreeMap::<&str, Vec<InputId>>::new();
    let mut signals = 0;
    for event in events {
        match &event.payload {
            Payload::Input(Input::Message(input)) => {
                came.entry("messages")
                    .or_default()
                    .push(input.input_id.clone());
            }
            Payload::ModuleInput(input) if *input.name == *"told" => {
                came.entry("inputs")
                    .or_default()
                    .push(input.input_id.clone());
            }
            Payload::Input(Input::Signal(input)) if input.signal_name == GO.as_str() => {
                signals += 1;
            }
            _ => {}
        }
    }
    for (what, came) in came {
        taken_in_turn(state, &came, &format!("{told}: {what}"));
    }
    let asked = begun(events);
    let answered = asked.iter().filter(|(step, asked)| {
        let done = state.step_phase(step) == Some(StepPhase::Completed);
        done && asked.get("signal").is_some()
    });
    let kept = state.signals.unmatched.iter();
    let kept = kept.filter(|held| held.signal_name == GO.as_str()).count();
    assert_eq!(answered.count() + kept, signals, "{told}: a signal is lost");

    if !state.is_terminal() {
        return;
    }
    let live = state.steps.values().find(|step| !step.phase.is_settled());
    assert!(live.is_none(), "{told}: {live:?} is under way");
    let left = Reading::of(events).unwrap_or_else(|why| panic!("{told}: {why}"));
    // One undone before its call answered at last is owed for all that.
    let is_undone =
        |step: &String| state.step_phase(&format!("undo-{step}")) == Some(StepPhase::Completed);
    let left: Vec<String> = left.owed.into_iter().filter(|s| !is_undone(s)).collect();
    let undone = undone(state, events);
    if state.status.status == RunStatus::Cancelled {
        return;
    }
    assert!(state.gates.is_empty(), "{told}: {:?}", state.gates);
    assert!(
        state.signals.awaited.is_empty(),
        "{told}: {:?}",
        state.signals
    );
    assert!(
        state.timers.iter().all(|timer| timer.fired),
        "{told}: {:?}",
        state.timers
    );
    let mut kids = state.children.values();
    assert!(
        kids.all(|kid| kid.status.is_some() || kid.cancel_requested),
        "{told}"
    );
    if state.status.status == RunStatus::Completed {
        // What it gave up on may have been done, which its author accepted.
        assert_eq!(undone, [""; 0], "{told}");
        return;
    }
    // A child's own is passed on in the child's words.
    let says_so = error.is_some_and(|why| why.message.contains("not undone: "));
    assert_eq!(!left.is_empty(), says_so, "{told}: {left:?}");
    assert!(!says_so || code == "not-undone", "{told}");
    if left.is_empty() {
        let mut expected = to_undo(state, events);
        expected.reverse();
        assert_eq!(undone, expected, "{told}: undone, of what was to be");
    }
}

// --- A test for a world ---

/// The seq of an event, and what was decided on it.
type Decided = (u64, Vec<Command>);

/// How long the function of a run is kept between its decisions, which its
/// log must not tell.
#[derive(Clone, Copy, Debug)]
pub enum Keeps {
    Always,
    Never,
    /// It is forgotten at causes nobody chose.
    ForAWhile,
}

/// A director that is a wrong one for a while.
#[derive(Clone)]
struct Deployed {
    now: Arc<Mutex<Workflow>>,
    right: Workflow,
    keeps: Keeps,
    dice: Arc<Mutex<Dice>>,
    /// What it decided last, and at which event. A test's run asks twice,
    /// and the second time would run every function from its start.
    last: Arc<Mutex<Option<Decided>>>,
    is_asked_twice: bool,
    /// The same one, which runs every function from its start: it must
    /// decide the same.
    beside: Option<Workflow>,
}

impl Deployed {
    fn new(right: Workflow, keeps: Keeps, seed: u64) -> Self {
        Self {
            now: Arc::new(Mutex::new(right.clone())),
            right,
            keeps,
            dice: Arc::new(Mutex::new(Dice(seed ^ 0xf0))),
            last: Arc::default(),
            is_asked_twice: false,
            beside: None,
        }
    }

    fn deploy(&self, workflow: Workflow) {
        *self.now.lock().unwrap() = workflow;
        *self.last.lock().unwrap() = None;
    }
}

impl Director for Deployed {
    fn director_ref(&self) -> &str {
        self.right.director_ref()
    }
    fn hash(&self) -> &str {
        self.right.hash()
    }
    fn directors(&self) -> &[Arc<dyn Director>] {
        self.right.directors()
    }
    fn tools(&self) -> &[Tool] {
        Director::tools(&self.right)
    }
    fn modules(&self) -> &[Arc<dyn Module>] {
        self.right.modules()
    }
    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        let seq = state.head;
        let mut last = self.last.lock().unwrap();
        if let Some((_, commands)) = last.as_ref().filter(|(at, _)| *at == seq) {
            return Ok(commands.clone());
        }
        let now = self.now.lock().unwrap();
        let is_forgotten = match self.keeps {
            Keeps::Always => false,
            Keeps::Never => true,
            Keeps::ForAWhile => self.dice.lock().unwrap().one_in(4),
        };
        if is_forgotten {
            now.forget_runs();
        }
        let commands = now.decide(state, cause)?;
        if let Some(beside) = &self.beside {
            beside.forget_runs();
            let [kept, replayed] =
                [&commands, &beside.decide(state, cause)?].map(|commands| format!("{commands:?}"));
            assert_eq!(kept, replayed, "at {seq}, kept and replayed");
        }
        *last = self.is_asked_twice.then(|| (seq, commands.clone()));
        Ok(commands)
    }
}

/// A workflow no run of another fits. It is given what that one is, since
/// what is tried again meanwhile is sent all the same: unless it is `bare`,
/// where an op or a child that comes due fails at once.
fn wrong(is_bare: bool) -> Workflow {
    async fn wrong(flow: Flow, _: u64) -> Result<String, Failure> {
        flow.call_tool(DO, &json!({ "of": "wrong" }))
            .named("wrong")
            .await
    }
    let wrong = Workflow::new("test/wander", "1", wrong);
    if is_bare {
        return wrong;
    }
    wrong.module(tally()).child(Agent::new("kid"))
}

/// Whether the function was deployed without what some of its steps need.
#[derive(Clone, Copy, PartialEq)]
enum Lean {
    NotYet,
    Deployed,
    Over,
}

/// Whether a step of this plan may be asked for and dropped in one poll.
fn lets_go(plan: &Plan) -> bool {
    match plan {
        Plan::Struck(_) => true,
        Plan::InTurn(plans)
        | Plan::AtMost(_, plans)
        | Plan::TryAtMost(_, plans)
        | Plan::Unordered(_, plans) => plans.iter().any(lets_go),
        Plan::Lenient(plan) | Plan::Within(_, plan) => lets_go(plan),
        Plan::Race(a, b) | Plan::Held(a, b, _) | Plan::Idle(a, b) => lets_go(a) || lets_go(b),
        Plan::Select(plans) => plans.iter().any(lets_go),
        _ => false,
    }
}

struct Player {
    dice: Dice,
    run: TestRun,
    said: usize,
}

impl Player {
    fn why(&mut self) -> Failure {
        let code = ["down", "interrupted", "refused", "aborted", "not-undone"][self.dice.pick(5)];
        let mut why = Failure::new(code, "as it is to");
        if code == "refused" {
            why.retryable = Some(false);
        }
        why
    }

    fn call(&mut self) -> bool {
        let calls = self.run.tool_calls();
        if calls.is_empty() {
            return false;
        }
        let call = calls[self.dice.pick(calls.len())];
        let tools = [DO, ONCE, UNDO];
        let tool = tools.into_iter().find(|tool| tool.as_str() == call.name);
        let tool = tool.unwrap().at(call.id.clone());
        if self.dice.one_in(5) {
            let why = self.why();
            self.run.tool_fails(tool, why);
        } else {
            let id = self.said;
            self.said += 1;
            self.run.tool_replies(tool, format!("ok {id}"));
        }
        true
    }

    fn asked(&self, port: &str) -> bool {
        self.run.asked().iter().any(|asked| asked.starts_with(port))
    }

    fn kid(&mut self) -> bool {
        let kids = self.run.state().children.values();
        let kids: Vec<_> = kids.filter(|kid| kid.status.is_none()).collect();
        if kids.is_empty() {
            return false;
        }
        let kid = kids[self.dice.pick(kids.len())];
        let (kid, stopped) = (
            kid.step_id.as_ref().unwrap().to_string(),
            kid.cancel_requested,
        );
        match self.dice.below(6) {
            0 => self.run.child_cancelled(&kid),
            _ if stopped => self.run.child_cancelled(&kid),
            1 => {
                let why = self.why();
                self.run.child_fails(&kid, why);
            }
            _ => self.run.child_replies(&kid, "grown"),
        }
        true
    }

    fn gate(&mut self) -> bool {
        let gates = self.run.state().gates.iter();
        let mut gates = gates.map(|open| open.gate.gate_id.to_string());
        let Some(gate) = gates.find(|gate| !is_parked_at(gate)) else {
            return false;
        };
        let answer = match self.dice.below(3) {
            0 => GateAnswer::denied("no"),
            _ => GateAnswer::approved(),
        };
        self.run.answer(&gate, answer);
        true
    }

    fn turn(&mut self) {
        match self.dice.below(28) {
            0..=9 => {
                self.call();
            }
            10..=12 if self.asked("inference.complete") => self.run.model_replies("a thought"),
            10..=14 if self.asked("tally") => {
                if self.dice.one_in(5) {
                    let why = self.why();
                    self.run.op_fails(ADD, why);
                } else {
                    self.run.op_replies(ADD, json!(0.1));
                }
            }
            13..=16 => {
                self.kid();
            }
            17 | 18 => {
                self.gate();
            }
            19 => self.run.signal(GO, self.said),
            20 | 21 => {
                self.said += 1;
                self.run.send(format!("m{}", self.said));
            }
            // One deeper than an event can hold that notes it.
            22 if self.dice.one_in(3) => {
                let deep = (0..62).fold(json!(self.said), |within, _| json!([within]));
                self.run.send_input(TOLD, &deep);
            }
            22 => self.run.send_input(TOLD, &json!({ "n": self.said })),
            _ => {
                let time = self.dice.minutes(4);
                self.run.pass(time);
            }
        }
    }
}

/// The log of the run a seed leads to, which is judged on the way.
pub fn log(seed: u64) -> Vec<Event> {
    log_kept(seed, Keeps::ForAWhile)
}

pub fn log_kept(seed: u64, keeps: Keeps) -> Vec<Event> {
    let trace = Trace::default();
    // One in five was not given the child it asks for.
    let is_childless = seed % 5 == 4;
    let right = match wanderer(&trace) {
        right if is_childless => right,
        right => right.child(Agent::new("kid")),
    };
    let mut held = Deployed::new(right.clone(), keeps, seed);
    held.is_asked_twice = true;
    let (whole, mut right) = (right.clone(), right);
    // What the function sees in code that lacks something is another tale.
    let lean_trace = Trace::default();
    let mut lean = Lean::NotYet;
    let mut dice = Dice(!seed);
    let restless = dice.below(120);
    let run = TestRun::start_beside([DO, ONCE, UNDO].map(ToolName::as_str), held.clone(), seed);
    let mut player = Player { dice, run, said: 0 };
    let who = format!("seed {seed}");
    let mut wrong_for = 0;
    // The codes of ours it may end with, for what was done to it.
    let mut may_be = Vec::new();
    if is_childless {
        may_be.push(NOT_CARRIED);
    }
    for turn in 0.. {
        assert!(turn < 5_000, "{who} never ends: {:?}", player.run);
        let state = player.run.state();
        let mut gates = state.gates.iter().map(|open| open.gate.gate_id.clone());
        let parked = gates.find(|gate| is_parked_at(gate));
        if let (Some(gate), Lean::Deployed, 0) = (&parked, lean, wrong_for) {
            // It let go of a step before it waited, which left nothing in the
            // log, and is refused that step now. The code it had mends it.
            assert!(lets_go(&Author::program(seed)), "{who}: {:?}", state.gates);
            lean = Lean::Over;
            right = whole.clone();
            held.deploy(right.clone());
            player.run.answer(gate, GateAnswer::approved());
            continue;
        }
        assert!(
            parked.is_none() || wrong_for > 0,
            "{who} parked: {:?}",
            state.gates
        );
        if state.is_terminal() {
            break;
        }
        if wrong_for > 0 {
            wrong_for -= 1;
            if wrong_for == 0 {
                held.deploy(right.clone());
                if let Some(gate) = parked {
                    let answer = if player.dice.one_in(8) {
                        may_be.push(CHANGED);
                        GateAnswer::denied("no")
                    } else {
                        GateAnswer::approved()
                    };
                    player.run.answer(&gate, answer);
                }
                continue;
            }
        } else if turn < restless && player.dice.one_in(60) {
            let is_bare = player.dice.one_in(2);
            if is_bare {
                may_be.push(NOT_CARRIED);
            }
            held.deploy(wrong(is_bare));
            wrong_for = 1 + player.dice.below(6);
        } else if turn < restless && lean == Lean::NotYet && player.dice.one_in(50) {
            // The same function goes on for good without the module, the child
            // or both: what the log holds is held, and what is new refused.
            lean = Lean::Deployed;
            may_be.push(NOT_CARRIED);
            right = match player.dice.below(3) {
                0 => wanderer(&lean_trace),
                1 if !is_childless => bare(&lean_trace).child(Agent::new("kid")),
                _ => bare(&lean_trace),
            };
            held.deploy(right.clone());
        }
        if turn < restless && player.dice.one_in(150) {
            player.run.cancel("enough");
        } else if turn < restless && player.dice.one_in(100) {
            player.run.stop("enough");
        } else {
            player.turn();
        }
        judge(&who, &may_be, player.run.state(), player.run.events());
    }
    // What comes after the end is recorded and changes nothing.
    while player.dice.one_in(2) && player.call() {}
    judge(&who, &may_be, player.run.state(), player.run.events());
    begin_again(&trace);
    begin_again(&lean_trace);
    player.run.events().to_vec()
}

// --- A process that dies ---

/// What became of a call is the same however often it is made, but for how
/// long it takes: `None` never returns.
fn fate(label: &str, nth: u64) -> Option<Result<Duration, Failure>> {
    let mut dice = Dice(label.bytes().fold(nth, |sum, byte| {
        sum.wrapping_mul(31).wrapping_add(byte.into())
    }));
    let long = dice.minutes(6) / 7;
    match dice.below(12) {
        0 => None,
        1 => Some(Err(Failure::new("down", "no answer"))),
        2 if nth == 0 => Some(Err(Failure::new("refused", "no"))),
        _ => Some(Ok(long)),
    }
}

/// What the tools did, and how often each was asked.
#[derive(Default)]
struct World {
    made: BTreeMap<String, bool>,
    asked: BTreeMap<String, u64>,
}

async fn acts(world: Arc<Mutex<World>>, with: Value) -> Result<String, Failure> {
    let text = |key: &str| with[key].as_str().map(String::from);
    if let Some(label) = text("undo") {
        tokio::time::sleep(MINUTE / 3).await;
        world.lock().unwrap().made.insert(label, false);
        return Ok("undone".into());
    }
    let label = text("of").unwrap();
    let nth = {
        let mut world = world.lock().unwrap();
        let asked = world.asked.entry(label.clone()).or_default();
        *asked += 1;
        *asked - 1
    };
    match fate(&label, nth) {
        Some(fate) => tokio::time::sleep(fate?).await,
        None if with["limited"] == true => std::future::pending().await,
        None => {}
    }
    if with["undoable"] == true {
        world.lock().unwrap().made.insert(label.clone(), true);
    }
    Ok(format!("{label} done"))
}

fn acting(name: Do, world: Arc<Mutex<World>>) -> Tool {
    Tool::with_shape(name.as_str(), "", Shape::object(), move |used: ToolUse| {
        acts(world.clone(), used.call.arguments.clone().into())
    })
}

/// Does what callers do, until the run ends: it says the same whichever
/// process it says it to.
async fn person(run: Run) {
    for n in 0..2_000_u32 {
        let report = match tokio::time::timeout(MINUTE, run.ended()).await {
            Ok(Ok(_)) => return,
            // It refused what came too late, and says so once.
            Ok(Err(RuntimeError::Refused(_))) => continue,
            Ok(Err(why)) => panic!("{why}"),
            Err(_) => run.report().await.expect("a report"),
        };
        // Each may find that the run has just ended.
        for open in &report.gates {
            assert!(!is_parked_at(&open.gate_id), "{report:?}");
            let _ = run.answer(open, GateAnswer::approved()).await;
        }
        let _ = match n % 7 {
            1 => run.send(format!("m{n}")).await,
            3 => run.signal(GO, n).await,
            5 => run.send_input(TOLD, &json!({ "n": n })).await,
            _ => Ok(()),
        };
    }
    panic!("the run never ends: {:?}", run.report().await);
}

/// The log of the program of this seed in a process that dies at some
/// append, which another goes on with. `None`: it was over by then.
pub async fn crashed(seed: u64) -> Option<Vec<Event>> {
    let mut dice = Dice(seed ^ 0xdead);
    let nth = 1 + dice.below(40);
    let at = match dice.below(2) {
        0 => DiesAt::Before(nth),
        _ => DiesAt::After(nth),
    };
    let world = Arc::new(Mutex::new(World::default()));
    let trace = Trace::default();
    let tool = |name: Do| {
        let world = world.clone();
        acting(name, world)
    };
    let kid = {
        let kid =
            |flow: Flow, with: Value| async move { flow.call_tool(DO, &with).idempotent().await };
        Workflow::new("kid", "1", kid).tool(acting(DO, world.clone()))
    };
    let wander = |trace: &Trace| {
        let wander = wanderer(trace).child(kid.clone());
        wander.tools([tool(DO), tool(ONCE), tool(UNDO)])
    };
    let seen_beside = Trace::default();
    let (wander, beside) = (wander(&trace), wander(&seen_beside));
    let runtime = || {
        // Its last decision may be in no log, so the next sees another.
        for trace in [&trace, &seen_beside] {
            *trace.lock().unwrap() = Seen::default();
        }
        let world = world.clone();
        let add = move |with: Value, _| {
            let world = world.clone();
            async move { acts(world, with).await.map(Value::from) }
        };
        let model = ScriptedBy::new(|_, about| say(format!("a thought of {about}")));
        LocalRuntime::builder().op(ADD, add).inference(model)
    };
    let keeps = [Keeps::Always, Keeps::ForAWhile][dice.pick(2)];
    let mut held = Deployed::new(wander.clone(), keeps, seed);
    held.beside = Some(beside);
    let (report, events): (RunReport, _) = crash(at, runtime, &held, seed, person).await?;
    let who = format!("seed {seed}, dead {at:?}");
    let modules: Vec<&dyn Module> = wander.modules().iter().map(|held| &**held).collect();
    let mut state = RunState::default();
    for event in &events {
        reduce_with(&mut state, &modules, event).unwrap();
    }
    assert_eq!(state.status.status, report.status, "{who}");
    judge(&who, &[], &state, &events);
    if report.status == RunStatus::Failed {
        let world = world.lock().unwrap();
        let left: Vec<_> = world.made.iter().filter(|(_, made)| **made).collect();
        assert!(left.is_empty(), "{who}: {:?} left {left:?}", report.error);
    }
    Some(events)
}

/// As [`crashed`], in a runtime of its own whose time passes at once.
pub fn dies(seed: u64) -> Option<Vec<Event>> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .start_paused(true)
        .build();
    runtime.unwrap().block_on(crashed(seed))
}

/// The seeds a test runs: the first `most`, or what `WANDER` says, which is
/// how many or `1431..1432`.
pub fn seeds(most: u64) -> std::ops::Range<u64> {
    let number = |text: &str| text.parse().expect("WANDER is a number or a range");
    match std::env::var("WANDER").ok() {
        None => 0..most,
        Some(asked) => match asked.split_once("..") {
            Some((from, to)) => number(from)..number(to),
            None => 0..number(&asked),
        },
    }
}

/// Runs these seeds on a few threads, and counts how their runs ended.
pub fn tour(
    seeds: std::ops::Range<u64>,
    log: impl Fn(u64) -> Option<Vec<Event>> + Sync,
) -> BTreeMap<String, usize> {
    const THREADS: usize = 4;
    let ends = Mutex::new(BTreeMap::new());
    std::thread::scope(|threads| {
        for first in 0..THREADS {
            let (seeds, log, ends) = (seeds.clone(), &log, &ends);
            threads.spawn(move || {
                for log in seeds.skip(first).step_by(THREADS).filter_map(log) {
                    *ends.lock().unwrap().entry(end_of(&log)).or_default() += 1;
                }
            });
        }
    });
    ends.into_inner().unwrap()
}

/// How a run ended: the kind of its end, and the code of its failure.
pub fn end_of(log: &[Event]) -> String {
    let state = corbits_core::state::fold(log, None);
    let error = state.status.error.as_ref();
    let code = error.and_then(Failure::code).unwrap_or_default();
    format!("run.{} {code}", state.status.status.as_str())
}
