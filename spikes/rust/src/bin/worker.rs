//! A worker: claims runs from a hub over the HTTP binding and executes them
//! with the demo agent on scripted ports, until the hub refuses it or it is
//! killed. It acts as the executor id the hub's answer to its claim names,
//! the id of the credential its token is.
//!
//! ```text
//! HUB_TOKEN=<executor token> worker <hub-url> [--insecure]
//! ```
//!
//! `--insecure` lets the token travel over plain http to a host that is not
//! loopback.

use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use interchange::demo::{Agent, EchoTools, ScriptedModel};
use interchange::director::{Director, Directors};
use interchange::event::FORMAT;
use interchange::executor::{Executor, ExecutorOptions};
use interchange::ports::driven::DrivenPorts;
use interchange::ports::http::{ClaimRequest, DirectorId, HttpPorts, Refusal};

/// How long the worker waits before claiming again when nothing was claimed.
const BACKOFF: Duration = Duration::from_millis(100);

const USAGE: &str = "usage: HUB_TOKEN=<executor token> worker <hub-url> [--insecure]";

#[tokio::main]
async fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (hub, insecure) = match args.as_slice() {
        [hub] => (hub, false),
        [hub, flag] if flag == "--insecure" => (hub, true),
        _ => {
            eprintln!("{USAGE}");
            return ExitCode::from(2);
        }
    };
    let Ok(token) = std::env::var("HUB_TOKEN") else {
        eprintln!("{USAGE}");
        return ExitCode::from(2);
    };
    let ports = match HttpPorts::new(hub, &token, insecure) {
        Ok(ports) => Arc::new(ports),
        Err(refusal) => {
            eprintln!("worker: {refusal}");
            return ExitCode::from(2);
        }
    };
    let agent: Arc<dyn Director> = Arc::new(Agent);
    let claim = ClaimRequest {
        max: 4,
        directors: vec![DirectorId::of(agent.as_ref())],
        format: FORMAT,
    };
    let executor_id = loop {
        match ports.identity().await {
            Ok(identity) => break identity.executor_id,
            Err(Refusal::Refused(error)) => {
                eprintln!("worker: the hub at {hub} refused this worker: {error}");
                return ExitCode::FAILURE;
            }
            Err(Refusal::Failed(error)) => {
                eprintln!("worker: {error}");
                tokio::time::sleep(BACKOFF).await;
            }
        }
    };
    let mut options =
        ExecutorOptions::new(executor_id, ports.clone(), ports.clone(), ports.clone());
    options.driven = DrivenPorts::default()
        .with("inference", Arc::new(ScriptedModel))
        .with("tools", Arc::new(EchoTools));
    options.directors = Arc::new(Directors::new(vec![agent.clone()]));
    let executor = Executor::new(options);
    loop {
        let claimed = match ports.claim(&claim).await {
            Ok(claimed) => claimed,
            Err(Refusal::Refused(error)) => {
                eprintln!("worker: the hub at {hub} refused this worker: {error}");
                return ExitCode::FAILURE;
            }
            Err(Refusal::Failed(error)) => {
                eprintln!("worker: {error}");
                tokio::time::sleep(BACKOFF).await;
                continue;
            }
        };
        if claimed.run_ids.is_empty() {
            tokio::time::sleep(BACKOFF).await;
        }
        for run_id in claimed.run_ids {
            match executor.run(&run_id).await {
                Ok(result) => eprintln!(
                    "worker: run {run_id}: {:?} at seq {}",
                    result.status, result.head
                ),
                Err(error) => eprintln!("worker: run {run_id}: {error}"),
            }
        }
    }
}
