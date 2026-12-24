//! This implementation as a testee of the shared rows, over stdio: `testee
//! rows` answers the pure subjects, `testee executor` the executor's
//! scenarios and `testee conversations` the ports' conversations.

use std::process::ExitCode;

use corbits_core_conformance as testee;

fn main() -> ExitCode {
    let mode = std::env::args().nth(1).unwrap_or_default();
    let (input, output) = (std::io::stdin().lock(), std::io::stdout());
    let served = match mode.as_str() {
        "rows" => testee::serve_rows(input, output),
        "executor" => testee::serve_executor(input, output),
        "conversations" => testee::serve_conversations(input, output),
        _ => {
            eprintln!("usage: testee rows|executor|conversations");
            return ExitCode::from(2);
        }
    };
    match served {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("testee: {error}");
            ExitCode::FAILURE
        }
    }
}
