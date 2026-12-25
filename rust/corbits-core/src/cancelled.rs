//! How this crate gives up a call.

use std::future::Future;

use tokio_util::sync::CancellationToken;

/// What `call` answers, or `None` once `stop` is cancelled. Of the two at
/// once the cancel is heard, unlike in the token's own
/// `run_until_cancelled`: whoever lost a lease acts on no answer.
pub(crate) async fn unless_cancelled<T>(
    stop: &CancellationToken,
    call: impl Future<Output = T>,
) -> Option<T> {
    tokio::select! {
        biased;
        () = stop.cancelled() => None,
        answer = call => Some(answer),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_cancel_is_heard_before_an_answer_that_is_there() {
        let stop = CancellationToken::new();
        assert_eq!(unless_cancelled(&stop, async { 1 }).await, Some(1));
        stop.cancel();
        assert_eq!(unless_cancelled(&stop, async { 1 }).await, None);
    }
}
