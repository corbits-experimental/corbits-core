use std::sync::Arc;

use base64::prelude::{Engine, BASE64_STANDARD};
use rcgen::{BasicConstraints, CertificateParams, CertifiedIssuer, IsCa, KeyPair, PublicKeyData};
use serde_json::json;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::mpsc;
use tokio_rustls::rustls::pki_types::PrivateKeyDer;
use tokio_rustls::rustls::ServerConfig;
use tokio_rustls::TlsAcceptor;

use super::*;
use crate::sha256::sha256;

const TOKEN: &str = "a-token";
const IDENTITY: &str = r#"{"executorId":"worker-1","new":"key"}"#;

fn http(status: &str, body: &str) -> String {
    let length = body.len();
    format!("HTTP/1.1 {status}\r\ncontent-length: {length}\r\n\r\n{body}")
}

/// Reads one request, headers and body, and answers it.
async fn serve(mut stream: impl AsyncRead + AsyncWrite + Unpin, answer: &str) -> String {
    let mut request = Vec::new();
    let mut chunk = [0; 4096];
    loop {
        let read = stream.read(&mut chunk).await.unwrap_or_default();
        request.extend_from_slice(&chunk[..read]);
        let text = String::from_utf8_lossy(&request).into_owned();
        let whole = text.split_once("\r\n\r\n").is_some_and(|(head, body)| {
            let head = head.to_lowercase();
            let length = head.split("content-length: ").nth(1);
            let length = length.and_then(|rest| rest.lines().next()?.parse().ok());
            body.len() >= length.unwrap_or(0)
        });
        if whole || read == 0 {
            let _ = stream.write_all(answer.as_bytes()).await;
            let _ = stream.shutdown().await;
            return text;
        }
    }
}

/// A server that gives every request this answer: its port, and the
/// requests it took.
async fn server(answer: String) -> (u16, mpsc::UnboundedReceiver<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let (took, requests) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let _ = took.send(serve(stream, &answer).await);
        }
    });
    (port, requests)
}

fn client(port: u16) -> HttpPorts {
    let endpoint = format!("http://127.0.0.1:{port}");
    HttpPorts::builder(endpoint, TOKEN).build().unwrap()
}

fn run() -> Id {
    Id::new("run-1").unwrap()
}

fn read_request() -> ReadRequest {
    ReadRequest::new(run())
}

/// An answer of a head and the bytes after it.
fn framed(head: &str, bytes: &str) -> String {
    format!(
        "HTTP/1.1 200 OK\r\ncorbits-head-length: {}\r\ncontent-length: {}\r\n\r\n{head}{bytes}",
        head.len(),
        head.len() + bytes.len()
    )
}

#[tokio::test]
async fn reads_an_answer_and_sends_the_token() {
    let (port, mut requests) = server(http("200 OK", IDENTITY)).await;
    let identity = client(port).identity().await.unwrap();
    assert_eq!(&*identity.executor_id, "worker-1");
    let request = requests.recv().await.unwrap();
    assert!(request.starts_with("POST /work/identity "), "{request}");
    assert!(request.contains("authorization: Bearer a-token"));
    assert!(request.contains("content-type: application/json"));
}

#[tokio::test]
async fn follows_no_redirect() {
    let (elsewhere, mut requests) = server(http("200 OK", IDENTITY)).await;
    let to = format!(
        "HTTP/1.1 307 x\r\nlocation: http://127.0.0.1:{elsewhere}/\r\ncontent-length: 0\r\n\r\n"
    );
    let (port, _held) = server(to).await;
    let refused = client(port).identity().await.unwrap_err();
    assert_eq!(refused.message(), "/work/identity answered 307");
    assert!(requests.try_recv().is_err());
}

#[test]
fn dials_loopback_past_the_environments_proxy() {
    // The variable is the process's, so the client is asked in a process of
    // its own: this test run again.
    const ASKED: &str = "CORBITS_TEST_LOOPBACK";
    let runtime = tokio::runtime::Runtime::new().unwrap();
    if let Ok(port) = std::env::var(ASKED) {
        let identity = runtime.block_on(client(port.parse().unwrap()).identity());
        assert_eq!(&*identity.unwrap().executor_id, "worker-1");
        return;
    }
    let ((proxy, mut proxied), (port, _held)) = runtime.block_on(async {
        (
            server(http("500 x", "")).await,
            server(http("200 OK", IDENTITY)).await,
        )
    });
    let output = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "ports::http::tests::dials_loopback_past_the_environments_proxy",
        ])
        .env(ASKED, port.to_string())
        .env("http_proxy", format!("http://127.0.0.1:{proxy}"))
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    assert!(proxied.try_recv().is_err());
}

#[tokio::test]
async fn gives_up_on_a_server_that_falls_silent() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let ports = HttpPorts::builder(endpoint, TOKEN)
        .idle_timeout(Duration::from_millis(50))
        .build()
        .unwrap();
    let silent = ports.identity().await.unwrap_err();
    assert_eq!(silent.kind(), PortErrorKind::Failed);
    assert!(silent.message().contains("said nothing for 50 ms"));
}

#[tokio::test]
async fn reads_no_more_of_an_answer_than_it_was_told() {
    let (port, _held) = server(http("200 OK", IDENTITY)).await;
    let ports = HttpPorts::builder(format!("http://127.0.0.1:{port}"), TOKEN)
        .max_answer_bytes(8)
        .build()
        .unwrap();
    let over = ports.identity().await.unwrap_err();
    assert!(over.message().ends_with("over 8 bytes"), "{over}");
}

#[tokio::test]
async fn tells_a_refusal_from_a_failure() {
    let says = r#"{"error":"denied","detail":"not this worker"}"#;
    for (status, kind) in [
        ("403 x", PortErrorKind::Refused),
        ("408 x", PortErrorKind::Failed),
        ("429 x", PortErrorKind::Failed),
        ("503 x", PortErrorKind::Failed),
    ] {
        let (port, _held) = server(http(status, says)).await;
        let error = client(port).identity().await.unwrap_err();
        assert_eq!(error.kind(), kind, "{status}");
        assert!(error.message().ends_with(": denied: not this worker"));
    }
}

#[tokio::test]
async fn names_an_event_of_a_format_it_does_not_read() {
    let event = json!([{
        "v": 2, "runId": "run-1", "seq": 1, "id": "e1",
        "at": "2026-01-01T00:00:00.000Z", "kind": "run.started", "data": {},
    }]);
    let (port, _held) = server(http("200 OK", &event.to_string())).await;
    let error = client(port).read(read_request()).await.unwrap_err();
    assert_eq!(error.kind(), PortErrorKind::UnsupportedFormat, "{error}");
}

#[tokio::test]
async fn a_refusal_keeps_what_the_server_said() {
    let says = r#"{"error":"run deleted","detail":"gone"}"#;
    let (port, _held) = server(http("410 Gone", says)).await;
    let error = client(port).read(read_request()).await.unwrap_err();
    let remote = RemoteError::of(&error).unwrap();
    assert_eq!(remote.status, 410);
    let failure = crate::problems::failure_of(410, remote.problem.as_ref().unwrap());
    assert_eq!(failure.code(), Some("run-deleted"));
}

#[tokio::test]
async fn a_double_is_read_as_it_was_written() {
    let input = r#"[{"kind":"input.signal","data":{"inputId":"i","name":"n","payload":0.9140641164648499}}]"#;
    let (port, _held) = server(http("200 OK", input)).await;
    let pull = PullRequest::new(run(), std::num::NonZeroU64::MIN);
    let inputs = client(port).pull(pull).await.unwrap();
    assert_eq!(inputs[0].data()["payload"], json!(0.914_064_116_464_849_9));
}

#[tokio::test]
async fn a_whole_number_is_read_however_it_is_spelled() {
    let (port, _held) = server(http("200 OK", r#"{"ok":true,"head":2.0}"#)).await;
    let answer = client(port).append(AppendRequest::fence(run(), 1)).await;
    assert_eq!(answer.unwrap().into_result(), Ok(2));
}

#[tokio::test]
async fn waits_for_an_append_as_long_as_it_takes_to_send() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        serve(stream, &http("200 OK", r#"{"ok":true,"head":1}"#)).await;
    });
    let ports = HttpPorts::builder(endpoint, TOKEN)
        .idle_timeout(Duration::from_millis(100))
        .build()
        .unwrap();
    let event = json!({
        "v": 1, "runId": "run-1", "id": "e1", "at": "2026-01-01T00:00:00.000Z",
        "actor": { "executorId": "a", "lease": 1 }, "kind": "checkpoint",
        "data": { "message": "m".repeat(200_000) },
    });
    let event = serde_json::from_value(event).unwrap();
    let append = AppendRequest::new(run(), 1, 0, vec![event]);
    let answer = ports.append(append).await.unwrap();
    assert_eq!(answer.into_result(), Ok(1));
}

#[tokio::test]
async fn puts_a_blob_as_a_head_and_its_bytes() {
    let name = format!("sha256-{}", "a".repeat(64));
    let answer = json!({ "blob": name, "size": 5 }).to_string();
    let (port, mut requests) = server(http("200 OK", &answer)).await;
    let put = client(port).put(&run(), Some(5), b"bytes").await.unwrap();
    assert_eq!((put.blob, put.size), (name, 5));
    let request = requests.recv().await.unwrap();
    assert!(request.starts_with("POST /ports/blobs/put "), "{request}");
    let head = r#"{"runId":"run-1","size":5}"#;
    assert!(request.contains(&format!("corbits-head-length: {}\r\n", head.len())));
    assert!(request.ends_with(&format!("\r\n\r\n{head}bytes")));
}

#[tokio::test]
async fn sends_no_blob_of_another_size_than_stated() {
    let (port, mut requests) = server(http("200 OK", "{}")).await;
    let put = client(port).put(&run(), Some(9), b"bytes").await;
    assert!(matches!(put, Err(PutError::Size(5))));
    assert!(requests.try_recv().is_err());
}

#[tokio::test]
async fn a_put_for_a_closed_run_is_told_from_any_other_refusal() {
    let (port, _held) = server(http("409 x", r#"{"error":"run closed"}"#)).await;
    let closed = client(port).put(&run(), None, b"").await;
    assert!(matches!(closed, Err(PutError::Closed(_))), "{closed:?}");
    let (port, _held) = server(http("409 x", r#"{"error":"run busy"}"#)).await;
    let busy = client(port).put(&run(), None, b"").await;
    assert!(matches!(busy, Err(PutError::Port(_))), "{busy:?}");
}

#[tokio::test]
async fn gets_the_part_of_a_blob_it_asks_for() {
    let (port, mut requests) = server(framed(r#"{"size":9}"#, "{abc}")).await;
    let range = crate::blobs::store::ByteRange {
        offset: 2,
        length: 5,
    };
    for (part, asked) in [
        (BlobPart::Content, r#"{"blob":"b","runId":"run-1"}"#),
        (
            BlobPart::Range(range),
            r#"{"blob":"b","range":{"length":5,"offset":2},"runId":"run-1"}"#,
        ),
        (
            BlobPart::Stored,
            r#"{"blob":"b","runId":"run-1","stored":true}"#,
        ),
    ] {
        let held = client(port).get(&run(), "b", part).await.unwrap().unwrap();
        assert_eq!((held.size, held.bytes.as_slice()), (9, &b"{abc}"[..]));
        let request = requests.recv().await.unwrap();
        assert!(request.starts_with("POST /ports/blobs/get "), "{request}");
        let (_, body) = request.split_once("\r\n\r\n").unwrap();
        let json = |text| serde_json::from_str::<serde_json::Value>(text).unwrap();
        assert_eq!(json(body), json(asked));
    }
}

#[tokio::test]
async fn a_blob_not_held_is_told_from_a_server_that_fails() {
    let (port, _held) = server(http("404 x", r#"{"error":"no such blob"}"#)).await;
    let absent = client(port).get(&run(), "b", BlobPart::Content).await;
    assert_eq!(absent.unwrap(), None);
    for (status, body) in [("404 x", r#"{"error":"not found"}"#), ("503 x", "")] {
        let (port, _held) = server(http(status, body)).await;
        let failed = client(port).get(&run(), "b", BlobPart::Content).await;
        assert!(failed.is_err(), "{status}");
    }
}

#[tokio::test]
async fn a_blob_cut_inside_its_head_is_an_error() {
    let cut = "HTTP/1.1 200 OK\r\ncorbits-head-length: 99\r\ncontent-length: 2\r\n\r\n{}";
    let (port, _held) = server(cut.into()).await;
    let got = client(port).get(&run(), "b", BlobPart::Content).await;
    assert!(got.is_err());
}

#[tokio::test]
async fn asks_for_the_sizes_of_blobs() {
    let (port, _held) = server(http("200 OK", "[3,null]")).await;
    let asked = ["a".to_string(), "b".to_string()];
    let sizes = client(port).stat(&run(), &asked).await.unwrap();
    assert_eq!(sizes, [Some(3), None]);
    assert!(client(port).stat(&run(), &asked[..1]).await.is_err());
    let deleted = client(port).delete(&run(), &Deleting::All).await;
    assert_eq!(deleted.unwrap_err().kind(), PortErrorKind::Refused);
}

#[tokio::test]
async fn waits_for_a_claim_as_long_as_it_asked_the_server_to_hold_it() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        serve(stream, &http("200 OK", r#"{"runIds":["run-1"],"new":1}"#)).await;
    });
    let ports = HttpPorts::builder(endpoint, TOKEN)
        .idle_timeout(Duration::from_millis(100))
        .build()
        .unwrap();
    let claim = ClaimRequest::new(1, Vec::new()).wait_ms(5_000);
    assert_eq!(ports.claim(&claim).await.unwrap().run_ids, [run()]);
}

#[test]
fn is_refused_when_made_wrongly_and_never_shows_the_token() {
    let refused = |endpoint: &str, token: &str| HttpPorts::builder(endpoint, token).build();
    let lan = refused("http://hub.lan", TOKEN);
    assert!(matches!(lan, Err(HttpSetupError::Endpoint(_))));
    let socket = refused("wss://hub.example", TOKEN);
    assert!(matches!(socket, Err(HttpSetupError::Scheme(_))));
    let newline = refused("http://localhost:1", "secret\n").unwrap_err();
    assert!(!newline.to_string().contains("secret"));
    let insecure = HttpPorts::builder("http://hub.lan", TOKEN).insecure(true);
    let shown = format!("{insecure:?} {:?}", insecure.clone().build().unwrap());
    assert!(!shown.contains(TOKEN), "{shown}");
}

struct Authority {
    issuer: CertifiedIssuer<'static, KeyPair>,
}

impl Authority {
    fn new() -> Self {
        let mut params = CertificateParams::new(Vec::new()).unwrap();
        params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        let issuer = CertifiedIssuer::self_signed(params, KeyPair::generate().unwrap()).unwrap();
        Self { issuer }
    }

    /// A TLS server whose certificate this authority issued for `name`: its
    /// port, and the pin of its key.
    async fn serve(&self, name: &str) -> (u16, String) {
        let key = KeyPair::generate().unwrap();
        let certificate = CertificateParams::new(vec![name.to_string()])
            .unwrap()
            .signed_by(&key, &self.issuer)
            .unwrap();
        let digest = sha256(&key.subject_public_key_info());
        let pin = format!("sha256/{}", BASE64_STANDARD.encode(digest));
        let provider = tokio_rustls::rustls::crypto::aws_lc_rs::default_provider();
        let config = ServerConfig::builder_with_provider(Arc::new(provider))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(
                vec![certificate.der().clone()],
                PrivateKeyDer::Pkcs8(key.serialize_der().into()),
            )
            .unwrap();
        let acceptor = TlsAcceptor::from(Arc::new(config));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                if let Ok(stream) = acceptor.accept(stream).await {
                    serve(stream, &http("200 OK", IDENTITY)).await;
                }
            }
        });
        (port, pin)
    }

    fn pem(&self) -> String {
        self.issuer.pem()
    }
}

#[tokio::test]
async fn trusts_the_ca_and_the_key_it_was_given_and_no_other() {
    let authority = Authority::new();
    let (port, pin) = authority.serve("localhost").await;
    let (misnamed, misnamed_pin) = authority.serve("hub.example").await;
    let stranger = Authority::new().pem();
    let other_pin = format!("sha256/{}", BASE64_STANDARD.encode([7; 32]));
    let asks = |port: u16, ca: String, pin: Option<String>| async move {
        let mut builder = HttpPorts::builder(format!("https://localhost:{port}"), TOKEN).ca(ca);
        if let Some(pin) = pin {
            builder = builder.pin(pin);
        }
        builder.build().unwrap().identity().await.is_ok()
    };
    assert!(asks(port, authority.pem(), None).await);
    assert!(asks(port, authority.pem(), Some(pin.clone())).await);
    assert!(!asks(port, authority.pem(), Some(other_pin)).await);
    // The pin is checked besides the chain and the host name.
    assert!(!asks(port, stranger, Some(pin)).await);
    assert!(!asks(misnamed, authority.pem(), None).await);
    assert!(!asks(misnamed, authority.pem(), Some(misnamed_pin)).await);
}

#[tokio::test]
async fn a_put_answered_with_no_blobs_name_is_an_error() {
    let (port, _held) = server(http("200 OK", r#"{"blob":"nope","size":0}"#)).await;
    let put = client(port).put(&run(), None, b"").await;
    assert!(matches!(put, Err(PutError::Port(_))), "{put:?}");
}
