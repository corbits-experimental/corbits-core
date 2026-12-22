//! The crypto port (§4.3): Ed25519 signatures, and envelopes sealed to an
//! X25519 key. The primitives are aws-lc's; only how they are put together
//! is the protocol's.

use aws_lc_rs::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN};
use aws_lc_rs::agreement::{agree, PrivateKey, UnparsedPublicKey as Peer, X25519};
use aws_lc_rs::encoding::{AsBigEndian, AsDer, Curve25519SeedBin, Pkcs8V1Der};
use aws_lc_rs::error::Unspecified;
use aws_lc_rs::hkdf::{Salt, HKDF_SHA256};
use aws_lc_rs::rand;
use aws_lc_rs::signature::{Ed25519KeyPair, KeyPair as _, UnparsedPublicKey, ED25519};
use base64::prelude::{Engine, BASE64_STANDARD};
use serde::{Deserialize, Serialize};

const KEY_BYTES: usize = 32;
const INFO: &[u8] = b"intx-seal-v1";
/// The PKCS#8 encoding of an X25519 private key before its 32 bytes
/// (RFC 8410 §7).
const X25519_PKCS8: [u8; 16] = [
    0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20,
];

/// Base64 of the raw public key and of the private key's PKCS#8 encoding.
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct KeyPair {
    pub public_key: String,
    pub private_key: String,
}

/// A key that is none, or an envelope that does not open. It says no more:
/// which of an envelope's parts was wrong is not the opener's to tell.
#[derive(Debug, thiserror::Error)]
#[error("{0}")]
pub struct CryptoError(&'static str);

impl From<Unspecified> for CryptoError {
    fn from(_: Unspecified) -> Self {
        Self("the cryptography failed")
    }
}

type Made<T> = Result<T, CryptoError>;

fn bytes_of(text: &str) -> Made<Vec<u8>> {
    let decoded = BASE64_STANDARD.decode(text);
    decoded.map_err(|_| CryptoError("it is not base64"))
}

pub fn generate_signing_key_pair() -> Made<KeyPair> {
    let pair = Ed25519KeyPair::generate()?;
    let private: Pkcs8V1Der = pair.as_der()?;
    Ok(KeyPair {
        public_key: BASE64_STANDARD.encode(pair.public_key()),
        private_key: BASE64_STANDARD.encode(private.as_ref()),
    })
}

pub fn generate_sealing_key_pair() -> Made<KeyPair> {
    let private = PrivateKey::generate(&X25519)?;
    let seed: Curve25519SeedBin = private.as_be_bytes()?;
    let encoded = [&X25519_PKCS8, seed.as_ref()].concat();
    Ok(KeyPair {
        public_key: BASE64_STANDARD.encode(private.compute_public_key()?),
        private_key: BASE64_STANDARD.encode(encoded),
    })
}

/// The Ed25519 signature of `content`.
pub fn sign(private_key: &str, content: &[u8]) -> Made<Vec<u8>> {
    let pair = Ed25519KeyPair::from_pkcs8_maybe_unchecked(&bytes_of(private_key)?)
        .map_err(|_| CryptoError("it is no Ed25519 private key"))?;
    Ok(pair.sign(content).as_ref().to_vec())
}

pub fn verify(public_key: &str, content: &[u8], signature: &[u8]) -> Made<bool> {
    let key = UnparsedPublicKey::new(&ED25519, bytes_of(public_key)?);
    Ok(key.verify(content, signature).is_ok())
}

/// The AES-256-GCM key two X25519 keys agree on, salted with the ephemeral
/// public one.
fn envelope_key(own: &PrivateKey, peer: &[u8], ephemeral: &[u8]) -> Made<LessSafeKey> {
    agree(own, Peer::new(&X25519, peer), Unspecified, |shared| {
        let extracted = Salt::new(HKDF_SHA256, ephemeral).extract(shared);
        let expanded = extracted.expand(&[INFO], &AES_256_GCM)?;
        Ok(LessSafeKey::new(UnboundKey::from(expanded)))
    })
    .map_err(CryptoError::from)
}

/// Seals `plaintext` to the holder of the recipient's private key: base64
/// of the ephemeral public key, the iv, and the ciphertext with its tag.
pub fn seal(recipient_public_key: &str, plaintext: &[u8], aad: &str) -> Made<String> {
    let own = PrivateKey::generate(&X25519)?;
    let ephemeral = own.compute_public_key()?;
    let recipient = bytes_of(recipient_public_key)?;
    let key = envelope_key(&own, &recipient, ephemeral.as_ref())?;
    let mut iv = [0; NONCE_LEN];
    rand::fill(&mut iv)?;
    let mut sealed = plaintext.to_vec();
    let nonce = Nonce::assume_unique_for_key(iv);
    key.seal_in_place_append_tag(nonce, Aad::from(aad), &mut sealed)?;
    let envelope = [ephemeral.as_ref(), &iv, &sealed].concat();
    Ok(BASE64_STANDARD.encode(envelope))
}

pub fn open(private_key: &str, envelope: &str, aad: &str) -> Made<Vec<u8>> {
    const CLOSED: CryptoError = CryptoError("the envelope does not open");
    let encoded = bytes_of(private_key)?;
    let own = encoded
        .strip_prefix(&X25519_PKCS8)
        .and_then(|seed| PrivateKey::from_private_key(&X25519, seed).ok())
        .ok_or(CryptoError("it is no X25519 private key"))?;
    let envelope = bytes_of(envelope)?;
    let (ephemeral, rest) = envelope.split_at_checked(KEY_BYTES).ok_or(CLOSED)?;
    let (iv, sealed) = rest.split_at_checked(NONCE_LEN).ok_or(CLOSED)?;
    let key = envelope_key(&own, ephemeral, ephemeral).map_err(|_| CLOSED)?;
    let nonce = Nonce::try_assume_unique_for_key(iv).map_err(|_| CLOSED)?;
    let mut opened = sealed.to_vec();
    let plaintext = key.open_in_place(nonce, Aad::from(aad), &mut opened);
    Ok(plaintext.map_err(|_| CLOSED)?.to_vec())
}
