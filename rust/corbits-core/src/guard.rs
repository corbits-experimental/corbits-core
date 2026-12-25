//! Keeping code the executor was given from taking it down: a panic of a
//! port or a director is that call's failure, as an error it answered is.

use std::any::Any;
use std::future::{poll_fn, Future};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::pin::Pin;
use std::task::Poll;

/// The most bytes of a message the executor itself writes into a log.
const MOST_WORDS: usize = 4096;

/// And of one written beside words of a sender's own, which left it little
/// room.
const FEW_WORDS: usize = 128;

/// What code that panicked said of it.
pub(crate) fn words(panic: &(dyn Any + Send)) -> &str {
    let text = (panic.downcast_ref::<&str>().copied())
        .or_else(|| panic.downcast_ref::<String>().map(String::as_str));
    text.unwrap_or("it did not say why")
}

/// What `code` answers, or what it panicked with. Where the program aborts
/// on a panic there is nothing to catch.
pub(crate) fn caught<T>(code: impl FnOnce() -> T) -> Result<T, String> {
    // What the code was given is not looked at again once it panicked.
    catch_unwind(AssertUnwindSafe(code)).map_err(|panic| format!("panicked: {}", words(&*panic)))
}

/// What the future `code` makes answers, or what either panicked with.
pub(crate) async fn caught_async<F: Future>(code: impl FnOnce() -> F) -> Result<F::Output, String> {
    let mut future: Pin<Box<F>> = Box::pin(caught(code)?);
    poll_fn(|cx| match caught(|| future.as_mut().poll(cx)) {
        Ok(Poll::Pending) => Poll::Pending,
        Ok(Poll::Ready(answer)) => Poll::Ready(Ok(answer)),
        Err(panic) => Poll::Ready(Err(panic)),
    })
    .await
}

/// A message cut to a length every event has room for. What it quotes may
/// be as long as an event, and a record that does not fit is one the
/// executor can never write, so the run would stand still.
pub(crate) fn brief(message: &str) -> String {
    cut(message, MOST_WORDS)
}

/// A message cut shorter still, for a record that has no room for `brief`'s.
pub(crate) fn briefest(message: &str) -> String {
    cut(message, FEW_WORDS)
}

fn cut(message: &str, most: usize) -> String {
    if message.len() <= most {
        return message.into();
    }
    let mut end = most;
    while !message.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}... ({} bytes, cut)", &message[..end], message.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cuts_a_long_message_between_characters() {
        assert_eq!(brief("short"), "short");
        let long = format!("a{}", "é".repeat(MOST_WORDS));
        let cut = brief(&long);
        assert!(cut.starts_with("aé") && cut.ends_with("(8193 bytes, cut)"));
        assert!(cut.len() < MOST_WORDS + 32);
    }

    #[tokio::test]
    async fn answers_a_panic_of_the_future_or_of_its_making() {
        assert_eq!(caught_async(|| async { 1 }).await, Ok(1));
        let later = caught_async(|| async {
            tokio::task::yield_now().await;
            panic!("no {}", "stock")
        });
        let later: Result<(), String> = later.await;
        assert_eq!(later, Err("panicked: no stock".into()));
        let making = caught_async(|| -> std::future::Ready<()> { panic!("early") });
        assert_eq!(making.await, Err("panicked: early".into()));
    }
}
