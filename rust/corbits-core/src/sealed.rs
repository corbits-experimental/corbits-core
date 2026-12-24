//! What only this crate can name.

/// Asked by the hidden method of each trait that only this crate implements,
/// so that a method can be added to one without breaking anybody.
#[derive(Clone, Copy, Debug)]
pub struct Seal;
