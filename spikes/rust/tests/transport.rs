mod support;

use interchange::ports::http::HttpPorts;
use interchange::transport::{endpoint_refusal, EndpointOptions};

#[test]
fn every_endpoint_is_accepted_or_refused_as_its_vector_says() {
    let wrong = support::wrong_answers("transport/endpoints.jsonl", |given| {
        let endpoint = given["endpoint"].as_str().unwrap_or_default();
        let options = EndpointOptions {
            insecure: given["insecure"].as_bool().unwrap_or(false),
            ca: given["ca"].as_str(),
            pin: given["pin"].as_str(),
        };
        match endpoint_refusal(endpoint, &options) {
            None => "accepted".into(),
            Some(refusal) => support::refused(refusal.reason),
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
        let refusal = endpoint_refusal(endpoint, &EndpointOptions::default()).unwrap();
        assert!(!refusal.message.contains("hunter2"), "{}", refusal.message);
    }
}

#[test]
fn a_client_is_refused_when_made_for_an_endpoint_its_token_may_not_reach() {
    assert!(HttpPorts::new("http://hub.lan", "t", false).is_err());
    assert!(HttpPorts::new("http://hub.lan", "t", true).is_ok());
    assert!(HttpPorts::new("http://127.0.0.1:8080", "t", false).is_ok());
}

#[test]
fn a_client_refuses_a_websocket_endpoint_the_rule_admits() {
    assert!(HttpPorts::new("ws://localhost:8081", "t", false).is_err());
    assert!(HttpPorts::new("wss://hub.example", "t", false).is_err());
}
