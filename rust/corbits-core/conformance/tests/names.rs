mod support;

use corbits_core::name::{
    match_name, match_word, name_refusal, parse_word, pattern_refusal, word_pattern_refusal,
    NameRefusal,
};
use serde_json::{json, Value};

fn answer(refusal: Option<NameRefusal>) -> Value {
    match refusal {
        None => "accepted".into(),
        Some(refused) => support::refused(refused.reason.code()),
    }
}

/// What `grammar` answers `value`.
fn judged(given: &Value) -> Value {
    let value = given["value"].as_str().unwrap_or_default();
    answer(match given["grammar"].as_str() {
        Some("name") => name_refusal(value),
        Some("pattern") => pattern_refusal(value),
        Some("word pattern") => word_pattern_refusal(value),
        other => panic!("no grammar {other:?}"),
    })
}

#[test]
fn every_name_vector_is_answered_as_it_says() {
    for file in ["names/valid.jsonl", "names/refused.jsonl"] {
        let wrong = support::wrong_answers(file, judged);
        assert!(wrong.is_empty(), "{file}: {wrong:#?}");
    }
}

#[test]
fn every_word_reads_or_is_refused_as_its_vector_says() {
    let wrong = support::wrong_answers("names/words.jsonl", |given| {
        match parse_word(given.as_str().unwrap_or_default()) {
            Ok(word) => {
                let mut read = json!({ "kind": word.kind, "value": word.value });
                if let Some(pool) = word.pool {
                    read["pool"] = Value::String(pool);
                }
                read
            }
            Err(refused) => answer(Some(refused)),
        }
    });
    assert!(wrong.is_empty(), "{wrong:#?}");
}

#[test]
fn a_pattern_covers_exactly_what_each_match_vector_says() {
    let wrong = support::wrong_answers("names/matches.jsonl", |given| {
        let pattern = given["pattern"].as_str().unwrap_or_default();
        let value = given["value"].as_str().unwrap_or_default();
        Value::Bool(match given["grammar"].as_str() {
            Some("name") => match_name(pattern, value),
            Some("word") => match_word(pattern, value),
            other => panic!("no grammar {other:?} to match"),
        })
    });
    assert!(wrong.is_empty(), "{wrong:#?}");
}

#[test]
fn a_refusal_says_what_is_wrong_in_a_sentence() {
    let refused = pattern_refusal("coder*").unwrap();
    assert_eq!(
        refused.message,
        r#""coder*" is not a pattern: a * stands alone, as the whole pattern or its last segment (P/*)"#
    );
}
