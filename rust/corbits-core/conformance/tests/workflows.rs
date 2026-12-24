//! Random workflows in random worlds, judged by what must be so of any run:
//! `support/wander.rs` says what. The TypeScript reference judges the logs of
//! more of them in `typescript.rs`. `WANDER=5000` runs that many of each, and
//! `WANDER=1431..1432` one again.

mod support;

use support::wander::{self, Keeps};

#[test]
fn whatever_a_program_does_and_whatever_comes_its_run_is_sound() {
    let ends = wander::tour(wander::seeds(400), |seed| Some(wander::log(seed)));
    println!("{ends:?}");
    for end in [
        "run.completed ",
        "run.cancelled ",
        "run.failed fails",
        "run.failed threw",
        "run.failed stopped",
    ] {
        assert!(ends.contains_key(end), "no {end} in {ends:?}");
    }
}

/// On the way each decision is held against that of a workflow which keeps
/// nothing.
#[test]
fn a_program_whose_process_dies_ends_as_it_would_have() {
    let ends = wander::tour(wander::seeds(200), wander::dies);
    println!("{ends:?}");
    assert!(ends.values().sum::<usize>() > 100, "{ends:?}");
}

#[test]
fn a_function_kept_or_run_again_writes_the_same_log() {
    let ends = wander::tour(wander::seeds(300), |seed| {
        let log = |keeps| wander::log_kept(seed, keeps);
        let replayed = log(Keeps::Never);
        for keeps in [Keeps::Always, Keeps::ForAWhile] {
            let kept = log(keeps);
            for (kept, replayed) in kept.iter().zip(&replayed) {
                assert_eq!(kept, replayed, "seed {seed}, {keeps:?}");
            }
            assert_eq!(kept.len(), replayed.len(), "seed {seed}, {keeps:?}");
        }
        Some(replayed)
    });
    println!("{ends:?}");
}
