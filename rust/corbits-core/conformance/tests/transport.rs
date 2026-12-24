mod support;

use corbits_core::transport::{check_endpoint, EndpointOptions};

#[test]
fn every_endpoint_is_accepted_or_refused_as_its_vector_says() {
    let wrong = support::wrong_answers("transport/endpoints.jsonl", |given| {
        let endpoint = given["endpoint"].as_str().unwrap_or_default();
        let options = EndpointOptions {
            insecure: given["insecure"].as_bool().unwrap_or(false),
            ca: given["ca"].as_str(),
            pin: given["pin"].as_str(),
        };
        match check_endpoint(endpoint, &options) {
            Ok(_) => "accepted".into(),
            Err(refusal) => support::refused(refusal.reason),
        }
    });
    assert!(wrong.is_empty(), "{wrong:#?}");
}

#[test]
fn no_message_repeats_an_endpoint_that_carries_userinfo() {
    for endpoint in [
        "http://user:hunter2@localhost:8080",
        "HTTP://user:hunter2@LOCALHOST",
    ] {
        let refusal = check_endpoint(endpoint, &EndpointOptions::default()).unwrap_err();
        assert!(!refusal.message.contains("hunter2"), "{}", refusal.message);
    }
}
