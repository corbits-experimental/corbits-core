//! What a crate that is strict with itself writes. `users_of_every_kind` in
//! ../tools.rs lints it, in edition 2021, and in edition 2024 with
//! `corbits-core` under another name.
#![deny(warnings, missing_docs, missing_debug_implementations)]
#![deny(unreachable_pub, unused_qualifications, clippy::all, clippy::pedantic)]

use std::sync::Arc;

use corbits_core::Agent;

/// The tools.
pub mod tools {
    use std::sync::Arc;

    use corbits_core::{tool, Failure, Shaped, ToolAnswer, ToolUse};
    use serde::{Deserialize, Serialize};

    /// A shop's till.
    #[derive(Debug)]
    pub struct Till;

    /// Charges the card.
    #[tool]
    pub async fn charge(
        /// The order.
        order: String,
        #[serde(default)] cents: u32,
        #[with] till: Arc<Till>,
        #[with] table: &'static str,
        used: ToolUse,
    ) -> Result<String, Failure> {
        Ok(format!("{order} {cents} {till:?} {table} {}", used.call.id))
    }

    /** Adds what it is given.
     * With names that a macro could have used. */
    #[tool]
    #[must_use]
    pub fn sum(r#type: Vec<i64>, sent: i64, object: Option<i64>) -> i64 {
        r#type.iter().sum::<i64>() + sent + object.unwrap_or(0)
    }

    /// Has a keyword for a name.
    #[tool(needs_approval)]
    #[inline]
    pub(crate) fn r#match(mut n: u32) -> ToolAnswer {
        n += 1;
        n.to_string().into()
    }

    /// Does nothing.
    #[tool]
    pub fn nothing() {}

    /// Is there in some builds.
    #[cfg(not(all()))]
    #[tool]
    pub fn left_out(nothing: NoSuchType) {}

    /// Is this module's own.
    #[tool]
    fn private(page: Page) -> Page {
        page
    }

    /// What takes a type of this crate.
    #[must_use]
    pub fn of_private() -> corbits_core::Tool {
        let _ = private(Page { r#in: Vec::new() }).r#in;
        private::tool()
    }

    /// Part of a list.
    #[derive(Debug, Shaped, Serialize, Deserialize)]
    struct Page {
        r#in: Vec<u32>,
    }

    /// Part of a list of anything.
    #[derive(Debug, Shaped, Serialize, Deserialize)]
    pub struct PageOf<T, const SIZE: usize = 3>
    where
        T: Clone,
    {
        /// What is in it.
        pub items: Vec<T>,
        /// What comes after.
        #[serde(skip_serializing_if = "Option::is_none")]
        pub next: Option<Box<T>>,
    }
}

/// An agent of them.
#[must_use]
pub fn agent() -> Agent {
    use tools::{charge, nothing, r#match, sum, Till};

    Agent::new("a")
        .tool(charge::tool(Arc::new(Till), "orders"))
        .tool(sum::tool())
        .tool(r#match::tool())
        .tool(nothing::tool())
        .tool(tools::of_private())
}

/// What a list's part is told as.
#[must_use]
pub fn shape() -> corbits_core::Shape {
    <tools::PageOf<u32> as corbits_core::Shaped>::shape()
}

/// A document that calls them.
pub mod documents {
    use corbits_core::document::{
        call, later, tool, wait, DocumentBuilder, InvalidDocument, Later, NewStep,
    };
    use corbits_core::{Shaped, WorkflowDocument};
    use serde::{Deserialize, Serialize};
    use std::time::Duration;

    use super::tools::{charge, nothing, r#match, sum};

    /// What is ordered.
    #[derive(Debug, Shaped, Serialize, Deserialize)]
    #[serde(rename_all = "camelCase")]
    pub struct Order {
        /// Its id.
        pub order_id: String,
        /// Its kind.
        pub r#type: String,
        pub(crate) lines: Vec<Line>,
        total: u32,
    }

    /// A line of it.
    #[derive(Debug, Shaped, Serialize, Deserialize)]
    pub struct Line {
        /// How many.
        pub count: i64,
    }

    /// What is answered.
    #[derive(Debug, Shaped, Serialize, Deserialize)]
    struct Done {
        first: Line,
        receipt: String,
        kind: String,
    }

    /// A charge that is tried again.
    pub fn charged(order: &Later<Order>) -> NewStep<String> {
        let charge = call!(charge {
            order: order.order_id,
            cents: order.total,
        });
        charge.retry(3, Duration::from_secs(1))
    }

    /// The document.
    ///
    /// # Errors
    ///
    /// Never: it is one.
    pub fn order() -> Result<WorkflowDocument, InvalidDocument> {
        let mut doc = DocumentBuilder::new("order");
        let order: Later<Order> = doc.input();
        let receipt = doc.add("charge", charged(&order));
        let step = call!(sum {
            r#type: [order.lines.at(0).count, 5, -1],
            sent: 7,
            object: None,
        });
        doc.add("sum", step.after(&receipt));
        doc.add("pause", wait(Duration::from_secs(1)).input(&receipt));
        doc.add(
            "nothing",
            call!(nothing {}).when(order.r#type.equals("gift")),
        );
        doc.add("match", call!(r#match { n: order.total }));
        doc.add("again", tool(charge::TOOL).input(order.read::<charge>()));
        doc.output(later!(Done {
            first: Line {
                count: order.lines.at(0).count,
            },
            receipt,
            kind: order.r#type,
        }));
        doc.build()
    }
}
