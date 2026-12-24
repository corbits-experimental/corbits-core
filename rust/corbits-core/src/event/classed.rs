//! Events of one class: the whole event, and what it holds as the type its
//! class gives it.

use std::ops::Deref;

use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Value;

use super::{parse_event, Event, Input, Intent, ModuleInput, Outcome, Payload};

/// Declares an event known to be of one class: `new` takes an event of that
/// class and no other. It reads as the `Event` it is and is written as it.
macro_rules! classed {
    ($(#[$doc:meta])* $name:ident: $($payload:ident)|+) => {
        $(#[$doc])*
        #[derive(Clone, Debug, PartialEq)]
        pub struct $name(Event);

        impl $name {
            /// `event`, or `None` when it is of another class.
            pub fn new(event: Event) -> Option<Self> {
                matches!(event.payload, $(Payload::$payload(_))|+).then_some(Self(event))
            }

            /// The event as one of any class.
            pub fn to_event(&self) -> Event {
                self.0.clone()
            }
        }

        impl Deref for $name {
            type Target = Event;
            fn deref(&self) -> &Event {
                &self.0
            }
        }

        impl Serialize for $name {
            fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                self.0.serialize(serializer)
            }
        }

        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                use serde::de::Error;
                let event = parse_event(Value::deserialize(deserializer)?).map_err(D::Error::custom)?;
                let kind = event.payload.kind();
                Self::new(event).ok_or_else(|| {
                    D::Error::custom(format!("{kind} is none of {}", stringify!($name)))
                })
            }
        }
    };
}

classed!(
    /// An `intent.*` event: a port was asked something.
    IntentEvent: Intent
);

classed!(
    /// An `outcome.*` event: what a port answered.
    OutcomeEvent: Outcome
);

classed!(
    /// An `input.*` event: something reached the run.
    InputEvent: Input | ModuleInput
);

/// What an input event holds: an input of the kernel's, or a module's.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Received<'a> {
    /// An input of the kernel's.
    Kernel(&'a Input),
    /// An input of a module's.
    Module(&'a ModuleInput),
}

impl IntentEvent {
    /// What was asked, and of which op.
    pub fn intent(&self) -> &Intent {
        match &self.0.event.payload {
            Payload::Intent(intent) => intent,
            _ => unreachable!("only made of an intent"),
        }
    }
}

impl OutcomeEvent {
    /// What was answered, and to which intent.
    pub fn outcome(&self) -> &Outcome {
        match &self.0.event.payload {
            Payload::Outcome(outcome) => outcome,
            _ => unreachable!("only made of an outcome"),
        }
    }
}

impl InputEvent {
    /// What reached the run.
    pub fn input(&self) -> Received<'_> {
        match &self.0.event.payload {
            Payload::Input(input) => Received::Kernel(input),
            Payload::ModuleInput(input) => Received::Module(input),
            _ => unreachable!("only made of an input"),
        }
    }
}
