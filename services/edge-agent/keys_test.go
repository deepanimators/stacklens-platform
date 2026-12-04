package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"testing"
)

func handover(t *testing.T, signer ed25519.PrivateKey, oldPub, newPub ed25519.PublicKey) KeyHandover {
	t.Helper()
	b, _ := json.Marshal(handoverBody{V: 1, Kind: "command_key_handover",
		OldPublicKey: base64.StdEncoding.EncodeToString(oldPub), NewPublicKey: base64.StdEncoding.EncodeToString(newPub), IssuedAt: "2026-12-01T00:00:00Z"})
	return KeyHandover{Payload: base64.StdEncoding.EncodeToString(b), Signature: base64.StdEncoding.EncodeToString(ed25519.Sign(signer, b))}
}

func TestAdoptHandovers(t *testing.T) {
	pub1, priv1, _ := ed25519.GenerateKey(rand.Reader)
	pub2, priv2, _ := ed25519.GenerateKey(rand.Reader)
	pub3, _, _ := ed25519.GenerateKey(rand.Reader)
	evilPub, evilPriv, _ := ed25519.GenerateKey(rand.Reader)
	b64 := base64.StdEncoding.EncodeToString

	newAgentWith := func(pinned ed25519.PublicKey) *Agent {
		return &Agent{dataDir: t.TempDir(), id: &Identity{CommandPublicKey: b64(pinned)}}
	}

	// A forged handover (not signed by the pinned key) is ignored.
	a := newAgentWith(pub1)
	if a.adoptHandovers([]KeyHandover{handover(t, evilPriv, pub1, evilPub)}) || a.id.CommandPublicKey != b64(pub1) {
		t.Fatal("forged handover was adopted")
	}
	// A valid chain is followed in any order, two steps: 1 → 2 → 3.
	chain := []KeyHandover{handover(t, priv2, pub2, pub3), handover(t, priv1, pub1, pub2)}
	if !a.adoptHandovers(chain) || a.id.CommandPublicKey != b64(pub3) {
		t.Fatalf("chain not followed: pinned %s", a.id.CommandPublicKey[:8])
	}
	saved, err := loadIdentity(a.dataDir)
	if err != nil || saved.CommandPublicKey != b64(pub3) {
		t.Fatal("new key wasn't saved")
	}
	// A handover from a key we never pinned doesn't apply.
	b := newAgentWith(evilPub)
	if b.adoptHandovers(chain) {
		t.Fatal("handover for another key was adopted")
	}
}
