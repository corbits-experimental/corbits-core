// The function of
// examples/06-workflow-code/02-a-function-that-never-returns.ts: it counts
// the steps of two from 0 to `n`, so an odd `n` is never reached and the
// loop never ends. The host stops it when it has spent the call's fuel.
fn steps(n: u64) -> Result<u64, String> {
    let mut at = 0u64;
    let mut steps = 0u64;
    while at != n {
        at = at.wrapping_add(2);
        steps += 1;
    }
    Ok(steps)
}

corbits_fn::export!(steps);
