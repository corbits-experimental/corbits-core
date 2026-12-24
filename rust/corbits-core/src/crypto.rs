//! The crypto port (§4.3): Ed25519 signatures, and envelopes sealed to an
//! X25519 key. The primitives are aws-lc's; only how they are put together
//! is the protocol's.
//!
//! Each key is a type of its own, so one of the wrong curve or the wrong
//! half does not compile. A private key is read and written as base64 of its
//! PKCS#8 encoding, a public one as base64 of its 32 raw bytes.
//!
//! ```
//! use corbits_core::crypto::{OpeningKey, SigningKey};
//!
//! # fn main() -> Result<(), corbits_core::crypto::CryptoError> {
//! let signing = SigningKey::generate()?;
//! let signature = signing.sign(b"content");
//! assert!(signing.verifying_key().verify(b"content", &signature));
//!
//! let opening = OpeningKey::generate()?;
//! let envelope = opening.sealing_key().seal(b"a secret", "run-1")?;
//! assert_eq!(opening.open(&envelope, "run-1")?, b"a secret");
//! # Ok(())
//! # }
//! ```

use std::fmt;
use std::str::FromStr;

use aws_lc_rs::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN};
use aws_lc_rs::agreement::{agree, PrivateKey, UnparsedPublicKey as Peer, X25519};
use aws_lc_rs::encoding::{AsBigEndian, AsDer, Curve25519SeedBin, Pkcs8V1Der};
use aws_lc_rs::error::Unspecified;
use aws_lc_rs::hkdf::{Salt, HKDF_SHA256};
use aws_lc_rs::rand;
use aws_lc_rs::signature::{Ed25519KeyPair, KeyPair as _, UnparsedPublicKey, ED25519};
use base64::prelude::{Engine, BASE64_STANDARD};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use zeroize::Zeroizing;

use crate::event::shapes::Proof;
use crate::event::text::NonEmpty;
use crate::in_words::debug_in_words;

const KEY_BYTES: usize = 32;
/// What a proof names an Ed25519 key by, before its base64.
const KEY_TAG: &str = "ed25519-";
const INFO: &[u8] = b"intx-seal-v1";
/// The PKCS#8 encoding of an X25519 private key before its 32 bytes
/// (RFC 8410 §7).
const X25519_PKCS8: [u8; 16] = [
    0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20,
];

/// Why a key, a signature or an envelope was not made or read.
#[derive(Clone, Copy, PartialEq, Eq, thiserror::Error)]
#[non_exhaustive]
pub enum CryptoError {
    /// The text is not a key of the kind asked for.
    #[error("it is no such key")]
    InvalidKey,
    /// The envelope is malformed, or was sealed to another key or with
    /// another `aad`: which is not the opener's to tell.
    #[error("the envelope does not open")]
    DoesNotOpen,
    /// The system's cryptography failed, its random source among it.
    #[error("the cryptography failed")]
    Backend,
}

debug_in_words!(CryptoError);

impl From<Unspecified> for CryptoError {
    fn from(_: Unspecified) -> Self {
        Self::Backend
    }
}

type Made<T> = Result<T, CryptoError>;

fn private_bytes(text: &str) -> Made<Zeroizing<Vec<u8>>> {
    let decoded = BASE64_STANDARD.decode(text);
    decoded
        .map(Zeroizing::new)
        .map_err(|_| CryptoError::InvalidKey)
}

macro_rules! public_key {
    ($(#[$doc:meta])* $name:ident) => {
        $(#[$doc])*
        ///
        /// Read and written, by serde too, as base64 of its 32 bytes.
        #[derive(Clone, Copy, PartialEq, Eq, Hash)]
        pub struct $name([u8; KEY_BYTES]);

        impl $name {
            /// The key's raw bytes.
            pub fn as_bytes(&self) -> &[u8; KEY_BYTES] {
                &self.0
            }

            fn of(raw: &[u8]) -> Made<Self> {
                let raw = raw.try_into().map_err(|_| CryptoError::InvalidKey)?;
                Ok(Self(raw))
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(&BASE64_STANDARD.encode(self.0))
            }
        }

        impl fmt::Debug for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(f, concat!(stringify!($name), "({})"), self)
            }
        }

        impl FromStr for $name {
            type Err = CryptoError;

            fn from_str(text: &str) -> Made<Self> {
                let raw = BASE64_STANDARD.decode(text);
                Self::of(&raw.map_err(|_| CryptoError::InvalidKey)?)
            }
        }

        impl Serialize for $name {
            fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.collect_str(self)
            }
        }

        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                let text = String::deserialize(deserializer)?;
                text.parse().map_err(serde::de::Error::custom)
            }
        }
    };
}

public_key!(
    /// An Ed25519 public key: whoever has it checks what its
    /// [`SigningKey`] signed.
    VerifyingKey
);

public_key!(
    /// An X25519 public key: whoever has it seals what only its
    /// [`OpeningKey`] opens.
    SealingKey
);

/// An Ed25519 private key.
///
/// It is not `Serialize`, and its `Debug` shows only the public half: the
/// key leaves this type through
/// [`to_pkcs8_base64`](Self::to_pkcs8_base64) alone. Its memory is wiped
/// when it is dropped.
pub struct SigningKey {
    pair: Ed25519KeyPair,
    public: VerifyingKey,
}

impl SigningKey {
    /// A new key, from the system's random source.
    ///
    /// # Errors
    ///
    /// [`CryptoError::Backend`] when that source, or the cryptography, fails.
    pub fn generate() -> Made<Self> {
        Self::of(Ed25519KeyPair::generate()?)
    }

    /// The key in base64 of its PKCS#8 encoding, as
    /// [`to_pkcs8_base64`](Self::to_pkcs8_base64) writes it.
    ///
    /// # Errors
    ///
    /// [`CryptoError::InvalidKey`] when the text is no Ed25519 private key.
    pub fn from_pkcs8_base64(text: &str) -> Made<Self> {
        let pair = Ed25519KeyPair::from_pkcs8_maybe_unchecked(&private_bytes(text)?);
        Self::of(pair.map_err(|_| CryptoError::InvalidKey)?)
    }

    fn of(pair: Ed25519KeyPair) -> Made<Self> {
        let public = VerifyingKey::of(pair.public_key().as_ref())?;
        Ok(Self { pair, public })
    }

    /// The private key itself, to keep somewhere safe: base64 of its PKCS#8
    /// encoding, wiped from memory when dropped.
    ///
    /// # Errors
    ///
    /// [`CryptoError::Backend`] when the cryptography gives no encoding.
    pub fn to_pkcs8_base64(&self) -> Made<Zeroizing<String>> {
        let encoded: Pkcs8V1Der = self.pair.as_der()?;
        Ok(BASE64_STANDARD.encode(encoded.as_ref()).into())
    }

    /// The public half, for whoever checks its signatures.
    pub fn verifying_key(&self) -> VerifyingKey {
        self.public
    }

    /// The 64-byte signature of `content`.
    pub fn sign(&self, content: &[u8]) -> Vec<u8> {
        self.pair.sign(content).as_ref().to_vec()
    }

    /// The signature of `content` as an event and an input carry one, with the
    /// key it is checked by: see [`Proof::holds_by`].
    ///
    /// Do not prove what others choose with a key that seals logs: they could
    /// hand you the statement of an event, and have a log signed that you
    /// never wrote. Give each use a key of its own.
    #[allow(clippy::missing_panics_doc, reason = "neither text is empty")]
    pub fn prove(&self, content: &[u8]) -> Proof {
        let sig = BASE64_STANDARD.encode(self.sign(content));
        Proof {
            key: NonEmpty::new(self.public.tagged()).expect("a tagged key"),
            sig: NonEmpty::new(sig).expect("64 bytes"),
        }
    }
}

impl fmt::Debug for SigningKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SigningKey")
            .field("public", &self.public)
            .finish_non_exhaustive()
    }
}

impl VerifyingKey {
    /// Whether `signature` is this key's of `content`. One that is
    /// malformed is not.
    pub fn verify(&self, content: &[u8], signature: &[u8]) -> bool {
        let key = UnparsedPublicKey::new(&ED25519, &self.0);
        key.verify(content, signature).is_ok()
    }

    /// The key a [`Proof`] names so, `ed25519-<base64>`.
    ///
    /// # Errors
    ///
    /// [`CryptoError::InvalidKey`] when the text names no Ed25519 key.
    pub fn from_tagged(name: &str) -> Made<Self> {
        let key = name.strip_prefix(KEY_TAG);
        key.ok_or(CryptoError::InvalidKey)?.parse()
    }

    /// The key as a [`Proof`] names it, `ed25519-<base64>`.
    pub fn tagged(&self) -> String {
        format!("{KEY_TAG}{self}")
    }
}

impl Proof {
    /// Whether it is this key's signature of `content`. The key is one you
    /// know the owner of, and not the one the proof names: anyone can sign,
    /// and name the key they did it with.
    ///
    /// ```
    /// use corbits_core::crypto::SigningKey;
    ///
    /// # fn main() -> Result<(), corbits_core::crypto::CryptoError> {
    /// let (ada, bob) = (SigningKey::generate()?, SigningKey::generate()?);
    /// let proof = ada.prove(b"Book the room.");
    /// assert!(proof.holds_by(&ada.verifying_key(), b"Book the room."));
    /// assert!(!proof.holds_by(&bob.verifying_key(), b"Book the room."));
    /// # Ok(()) }
    /// ```
    #[must_use]
    pub fn holds_by(&self, key: &VerifyingKey, content: &[u8]) -> bool {
        let is_named = VerifyingKey::from_tagged(&self.key).is_ok_and(|named| named == *key);
        is_named && is_signed(&self.key, &self.sig, content)
    }
}

/// Whether `sig` is of `content`, by the key of that name.
pub(crate) fn is_signed(key: &str, sig: &str, content: &[u8]) -> bool {
    let key = VerifyingKey::from_tagged(key).ok();
    let sig = BASE64_STANDARD.decode(sig).ok();
    key.zip(sig)
        .is_some_and(|(key, sig)| key.verify(content, &sig))
}

/// An X25519 private key.
///
/// It is not `Serialize`, and its `Debug` shows only the public half: the
/// key leaves this type through
/// [`to_pkcs8_base64`](Self::to_pkcs8_base64) alone. Its memory is wiped
/// when it is dropped.
pub struct OpeningKey {
    private: PrivateKey,
    public: SealingKey,
}

impl OpeningKey {
    /// A new key, from the system's random source.
    ///
    /// # Errors
    ///
    /// [`CryptoError::Backend`] when that source, or the cryptography, fails.
    pub fn generate() -> Made<Self> {
        Self::of(PrivateKey::generate(&X25519)?)
    }

    /// The key in base64 of its PKCS#8 encoding, as
    /// [`to_pkcs8_base64`](Self::to_pkcs8_base64) writes it.
    ///
    /// # Errors
    ///
    /// [`CryptoError::InvalidKey`] when the text is no X25519 private key.
    pub fn from_pkcs8_base64(text: &str) -> Made<Self> {
        let encoded = private_bytes(text)?;
        let private = encoded
            .strip_prefix(&X25519_PKCS8)
            .and_then(|seed| PrivateKey::from_private_key(&X25519, seed).ok());
        Self::of(private.ok_or(CryptoError::InvalidKey)?)
    }

    fn of(private: PrivateKey) -> Made<Self> {
        let public = SealingKey::of(private.compute_public_key()?.as_ref())?;
        Ok(Self { private, public })
    }

    /// The private key itself, to keep somewhere safe: base64 of its PKCS#8
    /// encoding, wiped from memory when dropped.
    ///
    /// # Errors
    ///
    /// [`CryptoError::Backend`] when the cryptography gives no encoding.
    pub fn to_pkcs8_base64(&self) -> Made<Zeroizing<String>> {
        let seed: Curve25519SeedBin = self.private.as_be_bytes()?;
        let encoded = Zeroizing::new([&X25519_PKCS8, seed.as_ref()].concat());
        Ok(BASE64_STANDARD.encode(&*encoded).into())
    }

    /// The public half, for whoever seals to this key.
    pub fn sealing_key(&self) -> SealingKey {
        self.public
    }

    /// What was sealed to this key with the same `aad`.
    ///
    /// # Errors
    ///
    /// [`CryptoError::DoesNotOpen`] whatever of the envelope is wrong.
    pub fn open(&self, envelope: &str, aad: &str) -> Made<Vec<u8>> {
        const CLOSED: CryptoError = CryptoError::DoesNotOpen;
        let envelope = BASE64_STANDARD.decode(envelope).map_err(|_| CLOSED)?;
        let (ephemeral, rest) = envelope.split_at_checked(KEY_BYTES).ok_or(CLOSED)?;
        let (iv, sealed) = rest.split_at_checked(NONCE_LEN).ok_or(CLOSED)?;
        let key = envelope_key(&self.private, ephemeral, ephemeral).map_err(|_| CLOSED)?;
        let nonce = Nonce::try_assume_unique_for_key(iv).map_err(|_| CLOSED)?;
        let mut opened = sealed.to_vec();
        let plaintext = key.open_in_place(nonce, Aad::from(aad), &mut opened);
        let size = plaintext.map_err(|_| CLOSED)?.len();
        opened.truncate(size);
        Ok(opened)
    }
}

impl fmt::Debug for OpeningKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("OpeningKey")
            .field("public", &self.public)
            .finish_non_exhaustive()
    }
}

/// The AES-256-GCM key two X25519 keys agree on, salted with the ephemeral
/// public one.
fn envelope_key(
    own: &PrivateKey,
    peer: &[u8],
    ephemeral: &[u8],
) -> Result<LessSafeKey, Unspecified> {
    agree(own, Peer::new(&X25519, peer), Unspecified, |shared| {
        let extracted = Salt::new(HKDF_SHA256, ephemeral).extract(shared);
        let expanded = extracted.expand(&[INFO], &AES_256_GCM)?;
        Ok(LessSafeKey::new(UnboundKey::from(expanded)))
    })
}

impl SealingKey {
    /// Seals `plaintext` to the holder of the private half: base64 of a new
    /// ephemeral public key, the iv, and the ciphertext with its tag. `aad`
    /// is not in the envelope, and opening it takes the same.
    ///
    /// # Errors
    ///
    /// [`CryptoError::InvalidKey`] when nothing can be sealed to this key, and
    /// [`CryptoError::Backend`] when the random source or the cryptography
    /// fails.
    pub fn seal(&self, plaintext: &[u8], aad: &str) -> Made<String> {
        let own = PrivateKey::generate(&X25519)?;
        let ephemeral = own.compute_public_key()?;
        let key = envelope_key(&own, &self.0, ephemeral.as_ref());
        let key = key.map_err(|_| CryptoError::InvalidKey)?;
        let mut iv = [0; NONCE_LEN];
        rand::fill(&mut iv)?;
        // With room for the tag: a buffer that grew would leave the plaintext
        // in the memory it freed.
        let mut sealed = Vec::with_capacity(plaintext.len() + key.algorithm().tag_len());
        sealed.extend_from_slice(plaintext);
        let nonce = Nonce::assume_unique_for_key(iv);
        key.seal_in_place_append_tag(nonce, Aad::from(aad), &mut sealed)?;
        let envelope = [ephemeral.as_ref(), &iv, &sealed].concat();
        Ok(BASE64_STANDARD.encode(envelope))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hex;

    /// The second test of RFC 8032 §7.1.
    const SEED: &str = "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb";
    const PUBLIC: &str = "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c";
    const SIGNATURE: &str = "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da\
                             085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00";
    const ED25519_PKCS8: &str = "302e020100300506032b657004220420";

    fn signing_key() -> SigningKey {
        let encoded = hex::decode(&format!("{ED25519_PKCS8}{SEED}")).unwrap();
        SigningKey::from_pkcs8_base64(&BASE64_STANDARD.encode(encoded)).unwrap()
    }

    #[test]
    fn signs_and_verifies_the_standard_vector() {
        let key = signing_key();
        assert_eq!(hex::encode(key.verifying_key().as_bytes()), PUBLIC);
        let signature = key.sign(&[0x72]);
        assert_eq!(hex::encode(&signature), SIGNATURE);
        assert!(key.verifying_key().verify(&[0x72], &signature));
        assert!(!key.verifying_key().verify(&[0x73], &signature));
        assert!(!key.verifying_key().verify(&[0x72], &signature[1..]));
    }

    #[test]
    fn a_private_key_shows_only_its_public_half() {
        let signing = signing_key();
        let opening = OpeningKey::generate().unwrap();
        assert_eq!(
            format!("{signing:?}"),
            format!(
                "SigningKey {{ public: VerifyingKey({}), .. }}",
                signing.verifying_key()
            )
        );
        assert_eq!(
            format!("{opening:?}"),
            format!(
                "OpeningKey {{ public: SealingKey({}), .. }}",
                opening.sealing_key()
            )
        );
    }

    #[test]
    fn a_key_is_read_back_as_it_was_written() {
        let signing = SigningKey::generate().unwrap();
        let again = SigningKey::from_pkcs8_base64(&signing.to_pkcs8_base64().unwrap()).unwrap();
        assert_eq!(again.verifying_key(), signing.verifying_key());
        let opening = OpeningKey::generate().unwrap();
        let again = OpeningKey::from_pkcs8_base64(&opening.to_pkcs8_base64().unwrap()).unwrap();
        assert_eq!(again.sealing_key(), opening.sealing_key());
        let public = serde_json::to_string(&opening.sealing_key()).unwrap();
        let read: SealingKey = serde_json::from_str(&public).unwrap();
        assert_eq!(read, opening.sealing_key());
    }

    #[test]
    fn what_is_no_key_of_its_kind_is_refused() {
        let signing = SigningKey::generate().unwrap();
        let opening = OpeningKey::generate().unwrap();
        let wrong = Some(CryptoError::InvalidKey);
        for text in ["AAAA", "not base64"] {
            assert_eq!(text.parse::<VerifyingKey>().err(), wrong);
            assert_eq!(SigningKey::from_pkcs8_base64(text).err(), wrong);
            assert_eq!(OpeningKey::from_pkcs8_base64(text).err(), wrong);
        }
        let signing = signing.to_pkcs8_base64().unwrap();
        assert_eq!(OpeningKey::from_pkcs8_base64(&signing).err(), wrong);
        let opening = opening.to_pkcs8_base64().unwrap();
        assert_eq!(SigningKey::from_pkcs8_base64(&opening).err(), wrong);
    }

    #[test]
    fn an_envelope_opens_whole_with_its_own_key_and_aad() {
        let key = OpeningKey::generate().unwrap();
        let envelope = key.sealing_key().seal(b"a secret", "run-1").unwrap();
        assert_eq!(key.open(&envelope, "run-1").unwrap(), b"a secret");
        let closed = Some(CryptoError::DoesNotOpen);
        assert_eq!(key.open(&envelope, "run-2").err(), closed);
        assert_eq!(key.open(&envelope[..64], "run-1").err(), closed);
        assert_eq!(key.open("not base64", "run-1").err(), closed);
        let other = OpeningKey::generate().unwrap();
        assert_eq!(other.open(&envelope, "run-1").err(), closed);
    }

    #[test]
    fn nothing_is_sealed_to_a_key_that_shares_no_secret() {
        let zero: SealingKey = BASE64_STANDARD.encode([0; 32]).parse().unwrap();
        assert_eq!(zero.seal(b"x", "").err(), Some(CryptoError::InvalidKey));
        let open = OpeningKey::generate().unwrap();
        let envelope = BASE64_STANDARD.encode([0; 80]);
        assert_eq!(
            open.open(&envelope, "").err(),
            Some(CryptoError::DoesNotOpen)
        );
    }
}
