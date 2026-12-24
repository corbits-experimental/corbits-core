//! A director made of a function.

use std::fmt;
use std::sync::Arc;

use crate::director::{in_vain, Cause, Command, Director, DirectorError, Draft};
use crate::modules::Module;
use crate::state::RunState;
use crate::tool::Tool;

type Decide = dyn Fn(&mut Draft<'_>) -> Result<(), DirectorError> + Send + Sync;

/// A [`Director`] that is a function of a [`Draft`], with what it carries.
///
/// ```
/// use corbits_core::testing::TestRun;
/// use corbits_core::{DirectorError, DirectorFn, Draft, On};
///
/// fn echo(run: &mut Draft<'_>) -> Result<(), DirectorError> {
///     match run.on() {
///         On::Started => run.complete(run.input::<String>()?),
///         _ => {}
///     }
///     Ok(())
/// }
///
/// let echo = DirectorFn::new("demo/echo", "1", echo);
/// assert_eq!(TestRun::start(echo, "hi").output(), Ok("hi".to_string()));
/// ```
///
/// Implement [`Director`] for a type of your own when what it carries is
/// known only to the type.
#[derive(Clone)]
pub struct DirectorFn {
    id: String,
    version: String,
    tools: Vec<Tool>,
    children: Vec<Arc<dyn Director>>,
    modules: Vec<Arc<dyn Module>>,
    decide: Arc<Decide>,
}

impl fmt::Debug for DirectorFn {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "DirectorFn({}@{})", self.id, self.version)
    }
}

impl DirectorFn {
    /// A director runs are started of as `id`: lowercase letters, digits,
    /// `-` and `/`. Raise `version` with any change of what `decide` does.
    pub fn new(
        id: impl Into<String>,
        version: impl Into<String>,
        decide: impl Fn(&mut Draft<'_>) -> Result<(), DirectorError> + Send + Sync + 'static,
    ) -> Self {
        Self {
            id: id.into(),
            version: version.into(),
            tools: Vec::new(),
            children: Vec::new(),
            modules: Vec::new(),
            decide: Arc::new(decide),
        }
    }

    /// Carries a tool, which the function calls.
    #[must_use]
    pub fn tool(self, tool: Tool) -> Self {
        self.tools([tool])
    }

    /// Carries these tools.
    #[must_use]
    pub fn tools(mut self, tools: impl IntoIterator<Item = Tool>) -> Self {
        self.tools.extend(tools);
        self
    }

    /// Holds a director the function starts runs of.
    #[must_use]
    pub fn child(mut self, director: impl Director + 'static) -> Self {
        self.children.push(Arc::new(director));
        self
    }

    /// Declares a module.
    #[must_use]
    pub fn module(mut self, module: Arc<dyn Module>) -> Self {
        self.modules.push(module);
        self
    }
}

impl Director for DirectorFn {
    fn director_ref(&self) -> &str {
        &self.id
    }

    fn hash(&self) -> &str {
        &self.version
    }

    fn directors(&self) -> &[Arc<dyn Director>] {
        &self.children
    }

    fn tools(&self) -> &[Tool] {
        &self.tools
    }

    fn modules(&self) -> &[Arc<dyn Module>] {
        &self.modules
    }

    fn decide(&self, state: &RunState, cause: &Cause) -> Result<Vec<Command>, DirectorError> {
        let mut run = Draft::new(state, cause).with_modules(&self.modules);
        (self.decide)(&mut run)?;
        let commands = run.finish()?;
        match in_vain(self, &commands) {
            None => Ok(commands),
            Some(why) => Err(why.into()),
        }
    }
}
