//! A parked run on a hub, given to workers that hold different versions of
//! its workflow, and looked after by a process that holds none.

use super::*;
use crate::document::{LoadedDocument, Registry};
use crate::workflow::Misfit;
use crate::{
    Flow, GateAnswer, Run, Runs, RuntimeError, SignalName, ToolAnswer, Workflow, WorkflowDocument,
};

/// Version `version`, which waits for the signal that `awaits` names.
fn version(version: &str, awaits: &'static str) -> Workflow {
    let waits = move |flow: Flow, _: Value| async move {
        let paid: Value = flow.signal(SignalName::new(awaits)).await?;
        Ok::<_, Failure>(json!({ "by": awaits, "paid": paid }))
    };
    Workflow::new("a", version, waits)
}

fn first() -> Workflow {
    version("1", "paid")
}

fn second() -> Workflow {
    version("2", "shipped")
}

/// A hub with one run of the workflow, which offers it to each worker once.
async fn hub() -> (Arc<Hub>, String) {
    let (hub, endpoint) = Hub::start(|path, nth| match path {
        "/work/claim" if nth % 2 == 0 => offer(&["run-1"]),
        _ => Stored,
    })
    .await;
    hub.run("run-1").await;
    (hub, endpoint)
}

/// Has a worker of these versions, the newest first, take the run, do what
/// there is to do of it, and stop.
async fn work_on<D: Director + 'static>(hub: &Hub, endpoint: &str, versions: Vec<D>) {
    let released = hub.asked("/ports/lease/release").len();
    let claimed = hub.asked("/work/claim").len();
    let stop = CancellationToken::new();
    let working = serves(endpoint, versions, &stop);
    hub.until("/ports/lease/release", released + 1).await;
    hub.until("/work/claim", claimed + 2).await;
    stop.cancel();
    ended(working).await.unwrap();
}

async fn push(hub: &Hub, kind: &str, data: Value) {
    let going = CancellationToken::new();
    let input = json!({ "kind": kind, "data": data });
    let (node, run) = (hub.node(), id("run-1"));
    node.push_input(&run, input, None, &going).await.unwrap();
}

async fn signal(hub: &Hub, name: &str, nth: usize) {
    let data = json!({ "inputId": format!("i-{nth}"), "signalId": format!("s-{nth}"),
        "signalName": name, "payload": nth });
    push(hub, "input.signal", data).await;
}

/// Answers the gate that was opened first of those still open.
async fn answer(hub: &Hub, answer: GateAnswer) {
    let gate = hub.state("run-1").await.gates[0].gate.gate_id.clone();
    let data = json!({ "inputId": "i-yes", "gateId": gate, "answer": answer });
    push(hub, "input.answer", data).await;
}

/// The run ended as the first version ends, with the signal it waited for.
async fn went_on_under_the_first(hub: &Hub, paid: usize) {
    let state = hub.state("run-1").await;
    assert_eq!(state.status.status, RunStatus::Completed);
    let first: Arc<dyn Director> = Arc::new(first());
    assert_eq!(state.status.director_hash.as_deref(), Some(first.hash()));
    let output = json!(state.status.output).to_string();
    assert!(output.contains(&format!(r#"\"paid\":{paid}"#)), "{output}");
}

#[tokio::test]
async fn a_worker_of_both_versions_takes_a_parked_run_back() {
    let (hub, endpoint) = hub().await;
    work_on(&hub, &endpoint, vec![first()]).await;
    signal(&hub, "other", 1).await;
    work_on(&hub, &endpoint, vec![second()]).await;
    assert_eq!(hub.state("run-1").await.gates.len(), 1);
    // Nobody approves it: what comes next for the run is enough.
    signal(&hub, "paid", 2).await;
    work_on(&hub, &endpoint, vec![second(), first()]).await;
    went_on_under_the_first(&hub, 2).await;
}

#[tokio::test]
async fn a_run_two_versions_parked_goes_back_to_the_one_it_went_on_under() {
    let (hub, endpoint) = hub().await;
    work_on(&hub, &endpoint, vec![first()]).await;
    signal(&hub, "other", 1).await;
    work_on(&hub, &endpoint, vec![second()]).await;
    signal(&hub, "other", 2).await;
    work_on(&hub, &endpoint, vec![version("3", "packed")]).await;
    assert_eq!(hub.state("run-1").await.gates.len(), 1);
    signal(&hub, "paid", 3).await;
    work_on(&hub, &endpoint, vec![version("3", "packed"), first()]).await;
    went_on_under_the_first(&hub, 3).await;
}

#[tokio::test]
async fn an_approval_after_a_rollback_has_the_run_go_on_at_once() {
    let (hub, endpoint) = hub().await;
    work_on(&hub, &endpoint, vec![first()]).await;
    signal(&hub, "paid", 1).await;
    work_on(&hub, &endpoint, vec![second()]).await;
    answer(&hub, GateAnswer::approved()).await;
    work_on(&hub, &endpoint, vec![first()]).await;
    went_on_under_the_first(&hub, 1).await;
}

/// One worker holds both versions and one the newest alone, and the hub gives
/// the run to each in turn. Each time takes something that came for the run,
/// so that no two workers hand it to and fro on their own.
#[tokio::test]
async fn two_workers_pass_a_run_on_no_more_often_than_something_comes_for_it() {
    let (hub, endpoint) = hub().await;
    work_on(&hub, &endpoint, vec![first()]).await;
    let mut heads = Vec::new();
    for nth in 1..=3 {
        signal(&hub, "other", 2 * nth).await;
        work_on(&hub, &endpoint, vec![second()]).await;
        assert_eq!(hub.state("run-1").await.gates.len(), 1);
        let parked = hub.state("run-1").await.head;
        // Offered again with nothing new, it is left as it is by either.
        work_on(&hub, &endpoint, vec![second(), first()]).await;
        work_on(&hub, &endpoint, vec![second()]).await;
        assert_eq!(hub.state("run-1").await.head, parked);

        signal(&hub, "other", 2 * nth + 1).await;
        work_on(&hub, &endpoint, vec![second(), first()]).await;
        assert!(hub.state("run-1").await.gates.is_empty());
        heads.push(hub.state("run-1").await.head);
    }
    // Each round writes as much as the one before it.
    assert_eq!(heads[1] - heads[0], heads[2] - heads[1]);
    signal(&hub, "paid", 9).await;
    work_on(&hub, &endpoint, vec![first()]).await;
    went_on_under_the_first(&hub, 9).await;
}

/// A document with a step of this name, and one that waits for a person.
fn document(done: &str) -> LoadedDocument {
    let document = json!({
        "id": "a",
        "steps": {
            done: { "compute": "mark" },
            "ask": { "tool": "ask" }
        }
    });
    let document = WorkflowDocument::from_json(document).unwrap();
    let registry = Registry::new().function("mark", "1", |mark: Value| mark);
    let ask = |_| async { Ok::<_, Failure>(ToolAnswer::ask(json!("May it?"))) };
    let ask = Tool::with_shape("ask", "", Shape::object(), ask);
    registry.tool(ask).load(&document).unwrap()
}

#[tokio::test]
async fn a_documents_run_is_taken_back_on_a_hub_too() {
    let (hub, endpoint) = hub().await;
    work_on(&hub, &endpoint, vec![document("begun")]).await;
    signal(&hub, "other", 1).await;
    work_on(&hub, &endpoint, vec![document("opened")]).await;
    assert_eq!(hub.state("run-1").await.gates.len(), 2);
    answer(&hub, GateAnswer::content("yes")).await;
    work_on(&hub, &endpoint, vec![document("opened"), document("begun")]).await;
    let state = hub.state("run-1").await;
    assert_eq!(state.status.status, RunStatus::Completed);
    let begun = document("begun");
    assert_eq!(state.status.director_hash.as_deref(), Some(begun.hash()));
}

/// A worker of these versions, the newest first, at work until `stop`.
fn serves<D: Director + 'static>(
    endpoint: &str,
    versions: Vec<D>,
    stop: &CancellationToken,
) -> task::JoinHandle<Outcome> {
    let ports = HttpPorts::builder(endpoint, "a-token").build().unwrap();
    let mut versions = versions.into_iter();
    let mut worker = Worker::builder(ports).director(versions.next().unwrap());
    for older in versions {
        worker = worker.previous(older);
    }
    work(worker.on_problem(|_, _| ()), stop)
}

/// A hub that offers a run whenever something waits for it, and its runs as
/// an operator's process has them: by the stores alone.
async fn hub_and_operator() -> (Arc<Hub>, String, Runs) {
    let (hub, endpoint) = Hub::start(|path, _| match path {
        "/work/claim" => Waiting,
        _ => Stored,
    })
    .await;
    let runs = Runs::over(hub.stores.clone());
    (hub, endpoint, runs)
}

/// Waits until the run is as told, however its workers get there.
async fn stands(run: &Run, as_told: impl Fn(&RunState) -> bool) {
    let stands = async {
        while !as_told(&run.state().await.unwrap()) {
            sleep(Duration::from_millis(5)).await;
        }
    };
    soon(stands).await;
}

/// A worker that was not told of the first version is at work beside one that
/// was. Whichever hears a cause decides it, and an operator's word frees the
/// run once the last of the former is gone.
#[tokio::test]
async fn an_operator_frees_a_run_two_workers_of_different_versions_have() {
    let (hub, endpoint, runs) = hub_and_operator().await;
    let run = runs.start("a", &"Hi").run_id("run-1").await.unwrap();
    let stop = CancellationToken::new();
    let working = serves(&endpoint, vec![first()], &stop);
    let awaits = |state: &RunState| !state.signals.awaited.is_empty();
    stands(&run, awaits).await;
    stop.cancel();
    ended(working).await.unwrap();

    let [stop_old, stop_new] = [(); 2].map(|()| CancellationToken::new());
    let old = serves(&endpoint, vec![second()], &stop_old);
    let new = serves(&endpoint, vec![second(), first()], &stop_new);
    for nth in 0..20 {
        run.signal("other", nth).await.unwrap();
    }
    stands(&run, |state| state.signals.unmatched.len() == 20).await;
    // Once nothing comes, neither hands it to the other.
    sleep(Duration::from_millis(300)).await;
    let state = run.state().await.unwrap();
    let moved = state.status.times_moved;
    assert!(moved <= 21, "moved {moved} times for 20 signals");
    sleep(Duration::from_millis(300)).await;
    assert_eq!(run.state().await.unwrap().head, state.head);

    // Alone, the one that cannot do else parks it, and does so again when it
    // is told to try.
    stop_new.cancel();
    ended(new).await.unwrap();
    run.signal("paid", 7).await.unwrap();
    stands(&run, |state| !state.gates.is_empty()).await;
    let at = run.state().await.unwrap().gates[0].gate.gate_id.clone();
    run.resume().await.unwrap();
    let is_again = |state: &RunState| state.gates.iter().any(|open| open.gate.gate_id != at);
    stands(&run, is_again).await;
    stop_old.cancel();
    ended(old).await.unwrap();

    let stop = CancellationToken::new();
    let working = serves(&endpoint, vec![second(), first()], &stop);
    run.resume().await.unwrap();
    let ended_with: Value = soon(run.output()).await.unwrap();
    assert_eq!(ended_with, json!({ "by": "paid", "paid": 7 }));
    went_on_under_the_first(&hub, 7).await;
    stop.cancel();
    ended(working).await.unwrap();
}

/// What an operator does about a deploy, with none of the code but what is to
/// be deployed: asks what it would park, sees that it did, and has the run go
/// on where a worker holds both.
async fn is_foreseen_and_mended<D: Director + 'static>(
    before: impl Fn() -> D,
    after: impl Fn() -> D,
) {
    let (_hub, endpoint, runs) = hub_and_operator().await;
    let run = runs.start("a", &"Hi").run_id("run-1").await.unwrap();
    let stop = CancellationToken::new();
    let working = serves(&endpoint, vec![before()], &stop);
    let waits = |state: &RunState| !state.signals.awaited.is_empty() || !state.gates.is_empty();
    stands(&run, waits).await;
    stop.cancel();
    ended(working).await.unwrap();

    assert!(runs.misfits(&before()).await.unwrap().is_empty());
    let misfits = runs.misfits(&after()).await.unwrap();
    let [(misfit, foreseen)] = &misfits[..] else {
        panic!("{misfits:?}");
    };
    assert_eq!(misfit.id(), run.id());

    let stop = CancellationToken::new();
    let working = serves(&endpoint, vec![after()], &stop);
    run.signal("other", 1).await.unwrap();
    let is_parked = async {
        loop {
            if let Some(misfit) = run.standing().await.unwrap().parked {
                return misfit;
            }
            sleep(Duration::from_millis(5)).await;
        }
    };
    // What was foreseen is what came, but for what a log does not tell.
    let came = soon(is_parked).await;
    match (foreseen, &came) {
        (Misfit::Changed { problem, .. }, Misfit::Changed { problem: came, .. }) => {
            assert_eq!(problem, came);
        }
        (foreseen, came) => assert_eq!(foreseen, came),
    }
    let why = soon(run.gate("nobody")).await.unwrap_err();
    assert!(matches!(why, RuntimeError::Failed(_)), "{why}");
    stop.cancel();
    ended(working).await.unwrap();

    let stop = CancellationToken::new();
    let working = serves(&endpoint, vec![after(), before()], &stop);
    run.resume().await.unwrap();
    stands(&run, |state| {
        state.status.director_hash.as_deref() == Some(before().hash())
    })
    .await;
    assert!(run.standing().await.unwrap().parked.is_none());
    stop.cancel();
    ended(working).await.unwrap();
}

#[tokio::test]
async fn an_operator_foresees_and_mends_the_deploy_of_a_workflow() {
    is_foreseen_and_mended(first, second).await;
}

#[tokio::test]
async fn an_operator_foresees_and_mends_the_deploy_of_a_document() {
    is_foreseen_and_mended(|| document("begun"), || document("opened")).await;
}
