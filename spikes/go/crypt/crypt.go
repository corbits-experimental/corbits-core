// Package crypt is the crypto port on the standard library: Ed25519
// signatures, and envelopes only their recipient's private key opens.
package crypt

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"errors"
	"fmt"
)

const (
	ivBytes  = 12
	keyBytes = 32
	sealInfo = "intx-seal-v1"
)

// KeyPair is a public key as base64 of its raw bytes, and its private key
// as base64 of its PKCS#8 encoding.
type KeyPair struct {
	PublicKey  string `json:"publicKey"`
	PrivateKey string `json:"privateKey"`
}

func pairOf(public []byte, private any) (KeyPair, error) {
	der, err := x509.MarshalPKCS8PrivateKey(private)
	return KeyPair{base64.StdEncoding.EncodeToString(public), base64.StdEncoding.EncodeToString(der)}, err
}

// SigningKeys makes an Ed25519 key pair.
func SigningKeys() (KeyPair, error) {
	public, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return KeyPair{}, err
	}
	return pairOf(public, private)
}

// SealingKeys makes an X25519 key pair.
func SealingKeys() (KeyPair, error) {
	private, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return KeyPair{}, err
	}
	return pairOf(private.PublicKey().Bytes(), private)
}

func privateKey[K any](encoded string) (key K, err error) {
	der, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return key, fmt.Errorf("private key: %w", err)
	}
	parsed, err := x509.ParsePKCS8PrivateKey(der)
	if err != nil {
		return key, fmt.Errorf("private key: %w", err)
	}
	key, ok := parsed.(K)
	if !ok {
		return key, errors.New("private key: it is of another kind")
	}
	return key, nil
}

func publicKey(encoded string) ([]byte, error) {
	raw, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return nil, fmt.Errorf("public key: %w", err)
	}
	if len(raw) != keyBytes {
		return nil, fmt.Errorf("public key: it is %d bytes, not %d", len(raw), keyBytes)
	}
	return raw, nil
}

// Sign signs content.
func Sign(private string, content []byte) ([]byte, error) {
	key, err := privateKey[ed25519.PrivateKey](private)
	if err != nil {
		return nil, err
	}
	return ed25519.Sign(key, content), nil
}

// Verify says whether signature is content's under a public key.
func Verify(public string, content, signature []byte) (bool, error) {
	key, err := publicKey(public)
	if err != nil {
		return false, err
	}
	return ed25519.Verify(key, content, signature), nil
}

// sealing is the cipher both ends of an envelope derive.
func sealing(private *ecdh.PrivateKey, public *ecdh.PublicKey, ephemeral []byte) (cipher.AEAD, error) {
	shared, err := private.ECDH(public)
	if err != nil {
		return nil, err
	}
	key, err := hkdf.Key(sha256.New, shared, ephemeral, sealInfo, keyBytes)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

// Seal encrypts plaintext for a recipient, bound to aad. An envelope is
// base64 of the ephemeral public key, the iv and the ciphertext.
func Seal(recipient string, plaintext []byte, aad string) (string, error) {
	raw, err := publicKey(recipient)
	if err != nil {
		return "", err
	}
	public, err := ecdh.X25519().NewPublicKey(raw)
	if err != nil {
		return "", err
	}
	ephemeral, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		return "", err
	}
	mine := ephemeral.PublicKey().Bytes()
	gcm, err := sealing(ephemeral, public, mine)
	if err != nil {
		return "", err
	}
	iv := make([]byte, ivBytes)
	_, _ = rand.Read(iv)
	envelope := gcm.Seal(append(mine, iv...), iv, plaintext, []byte(aad))
	return base64.StdEncoding.EncodeToString(envelope), nil
}

// Open decrypts an envelope sealed for a private key's owner and to aad.
func Open(private, envelope, aad string) ([]byte, error) {
	key, err := privateKey[*ecdh.PrivateKey](private)
	if err != nil {
		return nil, err
	}
	raw, err := base64.StdEncoding.DecodeString(envelope)
	if err != nil {
		return nil, fmt.Errorf("envelope: %w", err)
	}
	if len(raw) < keyBytes+ivBytes {
		return nil, errors.New("envelope: it is too short to be one")
	}
	public, err := ecdh.X25519().NewPublicKey(raw[:keyBytes])
	if err != nil {
		return nil, err
	}
	gcm, err := sealing(key, public, raw[:keyBytes])
	if err != nil {
		return nil, err
	}
	return gcm.Open(nil, raw[keyBytes:keyBytes+ivBytes], raw[keyBytes+ivBytes:], []byte(aad))
}
