// A function that asks the host for the time:
// examples/06-workflow-code/01-a-function-in-rust.ts shows it refused at
// load, since a function may import only its memory.
extern "C" {
    fn now() -> f64;
}

fn stamp(_: ()) -> Result<f64, String> {
    // SAFETY: never called; the library is refused before it runs.
    Ok(unsafe { now() })
}

corbits_fn::export!(stamp);
