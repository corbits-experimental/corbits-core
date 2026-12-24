//! A list of pages to fetch, as long as it comes, with at most three on
//! their way at a time: what failed is told beside what came back.
//! `cargo run --example fan-out`

use corbits_core::workflow::at_most;
use corbits_core::{tool, Failure, Flow, LocalRuntime, Tool, Workflow};
use serde::{Deserialize, Serialize};

/// Fetches a page, and answers how long it is.
#[tool]
fn fetch(url: String) -> Result<u32, String> {
    if url.contains("gone") {
        return Err("404".into());
    }
    Ok(u32::try_from(url.len()).unwrap_or(u32::MAX))
}

const AT_ONCE: usize = 3;

#[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
struct Fetched {
    bytes: u32,
    failed: Vec<String>,
}

async fn fetch_all(flow: Flow, urls: Vec<String>) -> Result<Fetched, Failure> {
    let pages = urls.iter().cloned();
    let pages = pages.map(|url| flow.call(fetch { url }));
    let mut fetched = Fetched::default();
    for (url, page) in urls.iter().zip(at_most(AT_ONCE, pages).await) {
        match page {
            Ok(bytes) => fetched.bytes += bytes,
            Err(why) => fetched.failed.push(format!("{url}: {}", why.message)),
        }
    }
    Ok(fetched)
}

fn fetcher(tool: Tool) -> Workflow {
    Workflow::new("demo/fetch-all", "1", fetch_all).tool(tool)
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let runtime = LocalRuntime::builder().build()?;
    let urls = ["a.example", "b.example/gone", "c.example", "d.example"];
    let run = runtime.start(&fetcher(fetch::tool()), urls).await?;
    println!("{:?}", run.output::<Fetched>().await?);
    // Fetched { bytes: 27, failed: ["b.example/gone: 404"] }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    use corbits_core::testing::TestRun;

    use super::*;

    fn start(pages: usize) -> TestRun {
        let urls: Vec<_> = (0..pages).map(|n| format!("p{n}")).collect();
        TestRun::start(fetcher(fetch::tool()), urls)
    }

    #[test]
    fn as_many_as_allowed_are_on_their_way_until_the_list_ends() {
        let mut run = start(5);
        for in_flight in [3, 3, 3, 2, 1] {
            assert_eq!(run.tool_calls().len(), in_flight);
            run.tool_replies(fetch::TOOL, 10);
        }
        assert_eq!(run.output::<Fetched>().unwrap().bytes, 50);
    }

    #[test]
    fn a_page_that_fails_stops_no_other() {
        let mut run = start(2);
        run.tool_fails(fetch::TOOL, Failure::new("gone", "404"));
        run.tool_replies(fetch::TOOL, 7);
        let fetched = Fetched {
            bytes: 7,
            failed: vec!["p0: 404".into()],
        };
        assert_eq!(run.output(), Ok(fetched));
    }

    #[test]
    fn no_pages_are_fetched_at_once() {
        assert_eq!(start(0).output::<Fetched>().unwrap().bytes, 0);
    }

    #[tokio::test]
    async fn a_long_list_is_never_more_than_three_at_a_time() {
        static NOW: AtomicUsize = AtomicUsize::new(0);
        static MOST: AtomicUsize = AtomicUsize::new(0);
        let tool = Tool::new(fetch::TOOL, "", |_: fetch| async {
            MOST.fetch_max(NOW.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
            tokio::time::sleep(Duration::from_millis(1)).await;
            NOW.fetch_sub(1, Ordering::SeqCst);
            Ok::<_, Failure>(1)
        });
        for pages in [20, 80, 200] {
            let urls: Vec<_> = (0..pages).map(|n| format!("p{n}")).collect();
            let begun = std::time::Instant::now();
            let runtime = LocalRuntime::builder().build().unwrap();
            let run = runtime.start(&fetcher(tool.clone()), urls);
            let fetched: Fetched = run.await.unwrap().output().await.unwrap();
            println!("{pages} pages in {:?}", begun.elapsed());
            assert_eq!(fetched.bytes, pages);
        }
        assert_eq!(MOST.load(Ordering::SeqCst), AT_ONCE);
    }
}
