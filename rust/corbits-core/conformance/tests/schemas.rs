//! That what the crates carry of the repository is what the repository has.

use corbits_core::WorkflowDocument;
use corbits_core_conformance::conformance_dir;
use serde_json::Value;

/// A crate is published without the repository, so it has a copy.
#[test]
fn the_schema_of_a_document_is_the_corpus_s() {
    let path = conformance_dir().join("schemas/workflow-stored.schema.json");
    let text = std::fs::read_to_string(&path).unwrap();
    let ours: Value = serde_json::from_str(&text).unwrap();
    assert!(
        WorkflowDocument::schema() == ours,
        "copy {} to rust/corbits-core/document/src",
        path.display()
    );
}
