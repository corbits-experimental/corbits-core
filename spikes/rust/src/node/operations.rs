//! The operations of the remote binding (§4.6), who calls each, and how.

use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Caller {
    Executor,
    Node,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum CallKind {
    Unary,
    /// Answered when there is something to answer, or its wait is up.
    Held,
    BytesIn,
    BytesOut,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Operation {
    pub operation: &'static str,
    pub caller: Caller,
    pub kind: CallKind,
}

const fn row(operation: &'static str, caller: Caller, kind: CallKind) -> Operation {
    Operation {
        operation,
        caller,
        kind,
    }
}

pub const OPERATIONS: [Operation; 26] = {
    use CallKind::{BytesIn, BytesOut, Held, Unary};
    use Caller::{Executor, Node};
    [
        row("log-store.append", Executor, Unary),
        row("log-store.read", Executor, Unary),
        row("log-store.head", Executor, Unary),
        row("log-store.list-runs", Node, Unary),
        row("log-store.delete", Node, Unary),
        row("lease.acquire", Executor, Unary),
        row("lease.renew", Executor, Unary),
        row("lease.release", Executor, Unary),
        row("lease.retire", Node, Unary),
        row("lease.holder", Node, Unary),
        row("lease.abandoned", Node, Unary),
        row("lease.listen", Node, Held),
        row("inbox.push", Node, Unary),
        row("inbox.pull", Executor, Held),
        row("inbox.ack", Executor, Unary),
        row("inbox.waiting", Node, Unary),
        row("inbox.listen", Node, Held),
        row("inbox.delete", Node, Unary),
        row("inbox.close", Node, Unary),
        row("blobs.put", Executor, BytesIn),
        row("blobs.get", Executor, BytesOut),
        row("blobs.stat", Executor, Unary),
        row("blobs.delete", Node, Unary),
        row("blobs.close", Node, Unary),
        row("work.identity", Executor, Unary),
        row("work.claim", Executor, Held),
    ]
};

/// The path an operation is called at.
pub fn route_of(operation: &str) -> String {
    let (port, op) = operation.split_once('.').unwrap_or((operation, ""));
    if port == "work" {
        format!("/work/{op}")
    } else {
        format!("/ports/{port}/{op}")
    }
}
