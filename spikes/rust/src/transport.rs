//! Where a client may send its credential. The rule is a grammar over the endpoint's ASCII text, judged
//! as written: nothing is normalised, so the string judged is the string
//! dialed, and every spelling it admits as loopback is read alike by every
//! parser.

/// The schemes the rule admits.
pub const SCHEMES: [&str; 4] = ["https", "wss", "http", "ws"];

/// Why `endpoint_refusal` refuses: `reason` is the protocol's code, the
/// first that applies (`userinfo`, `not-an-endpoint`, `scheme`,
/// `tls-option`, `not-loopback`); `message` this spike's own sentence.
#[derive(Debug, PartialEq, Eq)]
pub struct EndpointRefusal {
    pub reason: &'static str,
    pub message: String,
}

/// What a client is given beside the endpoint. Only `insecure` lifts a
/// refusal, and only `not-loopback`.
#[derive(Clone, Debug, Default)]
pub struct EndpointOptions<'a> {
    pub insecure: bool,
    pub ca: Option<&'a str>,
    pub pin: Option<&'a str>,
}

impl<'a> EndpointOptions<'a> {
    /// The options as a JSON configuration states them.
    pub fn from_json(options: &'a serde_json::Value) -> Self {
        let text = |key: &str| options.get(key).and_then(serde_json::Value::as_str);
        Self {
            insecure: options["insecure"] == true,
            ca: text("ca"),
            pin: text("pin"),
        }
    }
}

/// Whether a token can be sent as an HTTP bearer credential:
/// `[A-Za-z0-9._~+/-]+=*`.
pub fn is_bearer_token(token: &str) -> bool {
    let body = token.trim_end_matches('=');
    let takes = |b: u8| b.is_ascii_alphanumeric() || b"._~+/-".contains(&b);
    !body.is_empty() && body.bytes().all(takes)
}

/// An endpoint the grammar admits, in its parts.
#[derive(Debug, PartialEq, Eq)]
pub struct Endpoint<'a> {
    pub scheme: &'a str,
    pub host: &'a str,
    pub port: Option<u16>,
    /// From the `/` on, or empty.
    pub path: &'a str,
}

/// The schemes whose hop is TLS, and so take `ca` and `pin`.
fn tls(scheme: &str) -> bool {
    scheme == "https" || scheme == "wss"
}

fn scheme_fits(scheme: &str) -> bool {
    let mut bytes = scheme.bytes();
    bytes.next().is_some_and(|b| b.is_ascii_lowercase())
        && bytes.all(|b| {
            b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'+' || b == b'.' || b == b'-'
        })
}

fn label(text: &str) -> bool {
    let bytes = text.as_bytes();
    let end = |b: &u8| b.is_ascii_lowercase() || b.is_ascii_digit();
    bytes.first().is_some_and(end)
        && bytes.last().is_some_and(end)
        && bytes.iter().all(|b| end(b) || *b == b'-')
}

/// `0`, or `1` to `255` with no leading zero.
fn octet(text: &str) -> bool {
    let bytes = text.as_bytes();
    (1..=3).contains(&bytes.len())
        && bytes.iter().all(u8::is_ascii_digit)
        && (bytes.len() == 1 || bytes[0] != b'0')
        && text.parse::<u16>().is_ok_and(|n| n <= 255)
}

fn ipv4(host: &str) -> bool {
    let octets: Vec<&str> = host.split('.').collect();
    octets.len() == 4 && octets.iter().all(|o| octet(o))
}

/// `[` lower-case hex groups `]`: eight groups, or fewer with one `::`; no
/// embedded IPv4 and no zone.
fn ipv6(host: &str) -> bool {
    let Some(inner) = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')) else {
        return false;
    };
    let halves: Vec<&str> = inner.split("::").collect();
    if halves.len() > 2 {
        return false;
    }
    let group = |g: &str| {
        (1..=4).contains(&g.len())
            && g.bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    };
    let mut count = 0;
    for half in &halves {
        if half.is_empty() {
            continue;
        }
        for g in half.split(':') {
            if !group(g) {
                return false;
            }
            count += 1;
        }
    }
    if halves.len() == 2 {
        count <= 7
    } else {
        count == 8
    }
}

fn hostname(host: &str) -> bool {
    if host.starts_with('[') {
        return ipv6(host);
    }
    if !host.split('.').all(label) {
        return false;
    }
    // A last label that begins with a digit is an address, written in full.
    let last = host.rsplit('.').next().unwrap_or_default();
    if last.starts_with(|c: char| c.is_ascii_digit()) {
        ipv4(host)
    } else {
        true
    }
}

fn port(text: &str) -> Option<u16> {
    let bytes = text.as_bytes();
    let fits =
        (1..=5).contains(&bytes.len()) && bytes.iter().all(u8::is_ascii_digit) && bytes[0] != b'0';
    fits.then(|| text.parse::<u16>().ok()).flatten()
}

/// Printable ASCII but space, `?`, `#` and `\`, after a leading `/`.
fn path_fits(path: &str) -> bool {
    path.starts_with('/')
        && path
            .bytes()
            .all(|b| (0x21..=0x7e).contains(&b) && b != b'?' && b != b'#' && b != b'\\')
}

/// The endpoint's parts, or `None` when the grammar refuses it:
/// `scheme "://" host [":" port] ["/" path]`.
pub fn parse_endpoint(endpoint: &str) -> Option<Endpoint<'_>> {
    let (scheme, rest) = endpoint.split_once("://")?;
    let (authority, path) = rest.find('/').map_or((rest, ""), |at| rest.split_at(at));
    let bracketed = authority.rfind(']');
    let (host, port_text) = match authority.rfind(':') {
        Some(colon) if bracketed.is_none_or(|b| colon > b) => {
            (&authority[..colon], Some(&authority[colon + 1..]))
        }
        _ => (authority, None),
    };
    let port = match port_text {
        None => None,
        Some(text) => Some(port(text)?),
    };
    let fits = scheme_fits(scheme) && hostname(host) && (path.is_empty() || path_fits(path));
    fits.then_some(Endpoint {
        scheme,
        host,
        port,
        path,
    })
}

/// The loopback interface, decided on the string: `localhost` exactly, an
/// address whose first octet is 127, or `[::1]` exactly.
pub fn loopback(host: &str) -> bool {
    host == "localhost" || host == "[::1]" || (ipv4(host) && host.starts_with("127."))
}

/// Why a client may not send its credential to `endpoint`, or `None`. No
/// message repeats an endpoint that may carry a user name or password.
pub fn endpoint_refusal(endpoint: &str, options: &EndpointOptions) -> Option<EndpointRefusal> {
    let refused = |reason, message: String| Some(EndpointRefusal { reason, message });
    let authority = endpoint
        .split_once("://")
        .map_or("", |(_, rest)| rest.split('/').next().unwrap_or_default());
    if authority.contains('@') {
        return refused(
            "userinfo",
            "the endpoint carries a user name or password: give the credential as the token, never in the endpoint".into(),
        );
    }
    let Some(Endpoint { scheme, host, .. }) = parse_endpoint(endpoint) else {
        return refused(
            "not-an-endpoint",
            "the endpoint is not scheme://host[:port][/path] in lower case: give one such as https://hub.example or http://localhost:8080".into(),
        );
    };
    if !SCHEMES.contains(&scheme) {
        return refused(
            "scheme",
            format!("the scheme {scheme} is not one of {}", SCHEMES.join(", ")),
        );
    }
    let secure = if scheme == "ws" { "wss" } else { "https" };
    if !tls(scheme) && (options.ca.is_some() || options.pin.is_some()) {
        return refused(
            "tls-option",
            format!("ca and pin check a TLS certificate, and {scheme} has none: use {secure}"),
        );
    }
    if options.pin.is_some_and(|pin| !pin_fits(pin)) {
        return refused(
            "tls-option",
            "the pin is not sha256/<base64>: give the base64 SHA-256 of the server certificate's SubjectPublicKeyInfo".into(),
        );
    }
    if options
        .ca
        .is_some_and(|ca| !ca.contains("-----BEGIN CERTIFICATE-----"))
    {
        return refused(
            "tls-option",
            "ca is not a PEM certificate: give the CA's PEM text".into(),
        );
    }
    if tls(scheme) || options.insecure || loopback(host) {
        return None;
    }
    refused(
        "not-loopback",
        format!("{endpoint} is not loopback: use {secure}, or pass insecure: true"),
    )
}

/// `sha256/` and 43 base64 characters and `=`: a SHA-256 digest.
fn pin_fits(pin: &str) -> bool {
    pin.strip_prefix("sha256/")
        .and_then(|digest| digest.strip_suffix('='))
        .is_some_and(|digest| {
            digest.len() == 43
                && digest
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/')
        })
}
