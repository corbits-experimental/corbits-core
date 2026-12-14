package main

// The envelope of rules `port.crypto.*` (cases/envelope.ts), so a row can seal what
// a sidecar must open and open what an adapter sealed: an ephemeral X25519
// key agreed with the recipient's, HKDF-SHA256 salted with the ephemeral
// public key and labelled "intx-seal-v1", then AES-256-GCM. The envelope
// is base64 of the ephemeral public key, the IV and the sealed bytes.

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
)

const (
	sealKeyBytes = 32
	sealIVBytes  = 12
	sealInfo     = "intx-seal-v1"
)

func sealingPair() (*ecdh.PrivateKey, error) {
	return ecdh.X25519().GenerateKey(rand.Reader)
}

func sealAEAD(own *ecdh.PrivateKey, peer, salt []byte) (cipher.AEAD, error) {
	public, err := ecdh.X25519().NewPublicKey(peer)
	if err != nil {
		return nil, err
	}
	shared, err := own.ECDH(public)
	if err != nil {
		return nil, err
	}
	key, err := hkdf.Key(sha256.New, shared, salt, sealInfo, 32)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func seal(recipient string, plaintext []byte, aad string) (string, error) {
	peer, err := base64.StdEncoding.DecodeString(recipient)
	if err != nil {
		return "", err
	}
	ephemeral, err := sealingPair()
	if err != nil {
		return "", err
	}
	epk := ephemeral.PublicKey().Bytes()
	aead, err := sealAEAD(ephemeral, peer, epk)
	if err != nil {
		return "", err
	}
	iv := make([]byte, sealIVBytes)
	_, _ = rand.Read(iv)
	out := append(append(epk, iv...), aead.Seal(nil, iv, plaintext, []byte(aad))...)
	return base64.StdEncoding.EncodeToString(out), nil
}

func openEnvelope(own *ecdh.PrivateKey, envelope, aad string) ([]byte, error) {
	all, err := base64.StdEncoding.DecodeString(envelope)
	if err != nil {
		return nil, err
	}
	if len(all) < sealKeyBytes+sealIVBytes {
		return nil, errors.New("the envelope is too short to open")
	}
	epk := all[:sealKeyBytes]
	aead, err := sealAEAD(own, epk, epk)
	if err != nil {
		return nil, err
	}
	iv := all[sealKeyBytes : sealKeyBytes+sealIVBytes]
	return aead.Open(nil, iv, all[sealKeyBytes+sealIVBytes:], []byte(aad))
}
