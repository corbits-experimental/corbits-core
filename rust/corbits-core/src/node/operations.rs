//! The operations of the remote binding (§4.6), who calls each, and how.

use serde::Serialize;

/// Who calls an operation.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Caller {
    /// An executor, over the remote binding as well as in process.
    Executor,
    /// The node alone, which no binding carries.
    Node,
}

/// How an operation's call is carried.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum CallKind {
    /// One request, answered at once.
    Unary,
    /// Answered when there is something to answer, or its wait is up.
    Held,
    /// Its request carries bytes beside its head.
    BytesIn,
    /// Its answer does.
    BytesOut,
}

/// One operation of a node's ports.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Operation {
    /// Its name, `<port>.<operation>`.
    pub operation: &'static str,
    /// Who calls it.
    pub caller: Caller,
    /// How its call is carried.
    pub kind: CallKind,
}

const fn row(operation: &'static str, caller: Caller, kind: CallKind) -> Operation {
    Operation {
        operation,
        caller,
        kind,
    }
}

/// Every operation there is.
pub static OPERATIONS: &[Operation] = {
    use CallKind::{BytesIn, BytesOut, Held, Unary};
    use Caller::{Executor, Node};
    &[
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

/// The path an executor calls an operation at, or `None` for a node's own
/// operation, which has no path, and for a name that is none.
pub fn route_of(operation: &str) -> Option<String> {
    let known = OPERATIONS.iter().find(|row| row.operation == operation)?;
    let (port, op) = operation.split_once('.')?;
    match (known.caller, port) {
        (Caller::Node, _) => None,
        (Caller::Executor, "work") => Some(format!("/work/{op}")),
        (Caller::Executor, _) => Some(format!("/ports/{port}/{op}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_executors_operation_has_a_route() {
        for row in OPERATIONS {
            let route = route_of(row.operation);
            assert_eq!(route.is_some(), row.caller == Caller::Executor, "{row:?}");
        }
        assert_eq!(route_of("log-store.nonsense"), None);
        assert_eq!(route_of("work.claim").as_deref(), Some("/work/claim"));
    }
}
