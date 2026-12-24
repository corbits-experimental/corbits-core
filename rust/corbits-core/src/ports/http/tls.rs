//! The TLS a client of a node speaks: 1.2 or later, against the platform's
//! CAs or the one given, and against a pinned key when there is one.

use std::sync::Arc;

use base64::prelude::{Engine, BASE64_STANDARD};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::client::WebPkiServerVerifier;
use rustls::crypto::aws_lc_rs;
use rustls::pki_types::pem::PemObject;
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{ClientConfig, DigitallySignedStruct, RootCertStore, SignatureScheme};
use webpki::EndEntityCert;

use super::HttpSetupError;
use crate::sha256::sha256;

/// The client's TLS: `ca` is a PEM trusted in place of the platform's CAs,
/// `pin` the `sha256/<base64>` of the server key's `SubjectPublicKeyInfo`.
pub(super) fn config(ca: Option<&str>, pin: Option<&str>) -> Result<ClientConfig, HttpSetupError> {
    let fails = |error: rustls::Error| HttpSetupError::Tls(error.to_string());
    let provider = Arc::new(aws_lc_rs::default_provider());
    let roots = Arc::new(roots(ca)?);
    let builder = ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .map_err(fails)?;
    let Some(pin) = pin else {
        return Ok(builder.with_root_certificates(roots).with_no_client_auth());
    };
    let chain = WebPkiServerVerifier::builder_with_provider(roots, provider)
        .build()
        .map_err(|error| HttpSetupError::Tls(error.to_string()))?;
    let pinned = Pinned {
        chain,
        pin: pin.into(),
    };
    Ok(builder
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(pinned))
        .with_no_client_auth())
}

/// The TLS of a client that speaks plain http only: it trusts no one.
/// reqwest asks for one all the same.
pub(super) fn unused() -> Result<ClientConfig, HttpSetupError> {
    let builder = ClientConfig::builder_with_provider(Arc::new(aws_lc_rs::default_provider()))
        .with_safe_default_protocol_versions()
        .map_err(|error| HttpSetupError::Tls(error.to_string()))?;
    let roots = RootCertStore::empty();
    Ok(builder.with_root_certificates(roots).with_no_client_auth())
}

fn roots(ca: Option<&str>) -> Result<RootCertStore, HttpSetupError> {
    let mut roots = RootCertStore::empty();
    let Some(ca) = ca else {
        let native = rustls_native_certs::load_native_certs();
        roots.add_parsable_certificates(native.certs);
        if roots.is_empty() {
            let why = native.errors.first().map(ToString::to_string);
            return Err(HttpSetupError::Tls(format!(
                "the platform has no CA certificates{}",
                why.map(|why| format!(": {why}")).unwrap_or_default()
            )));
        }
        return Ok(roots);
    };
    let unread = |error: String| HttpSetupError::Tls(format!("the ca: {error}"));
    for certificate in CertificateDer::pem_slice_iter(ca.as_bytes()) {
        let certificate = certificate.map_err(|error| unread(error.to_string()))?;
        roots
            .add(certificate)
            .map_err(|error| unread(error.to_string()))?;
    }
    if roots.is_empty() {
        return Err(unread("it holds no certificate".into()));
    }
    Ok(roots)
}

/// Checks the pinned key besides the chain and the host name, never in
/// their place.
#[derive(Debug)]
struct Pinned {
    chain: Arc<WebPkiServerVerifier>,
    pin: String,
}

impl ServerCertVerifier for Pinned {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        server_name: &ServerName<'_>,
        ocsp_response: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let verified = self.chain.verify_server_cert(
            end_entity,
            intermediates,
            server_name,
            ocsp_response,
            now,
        )?;
        let certificate = EndEntityCert::try_from(end_entity)
            .map_err(|error| rustls::Error::General(error.to_string()))?;
        let key = sha256(&certificate.subject_public_key_info());
        if format!("sha256/{}", BASE64_STANDARD.encode(key)) == self.pin {
            return Ok(verified);
        }
        let message = format!("the server's key is not the one pinned ({})", self.pin);
        Err(rustls::Error::General(message))
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        self.chain.verify_tls12_signature(message, cert, dss)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        self.chain.verify_tls13_signature(message, cert, dss)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.chain.supported_verify_schemes()
    }
}
