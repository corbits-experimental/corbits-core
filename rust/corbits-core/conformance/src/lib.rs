//! This implementation as a testee of the shared, language-neutral rows:
//! each subject calls the library with what a row gives and shows what it
//! answered. Nothing here knows a row or its answer.

mod corpus;
mod durable;
pub mod fixtures;
mod json;
mod log;
mod node;
mod parse;
mod protocol;
mod rows;
mod runs;
mod scenario;
mod shapes;
mod subject;
mod talk;
mod values;
mod workflow;

pub use corpus::{conformance_dir, RunGiven};
pub use rows::serve_rows;
pub use scenario::{matches, observe, serve_executor, Answer as ScenarioAnswer};
pub use talk::serve_conversations;
