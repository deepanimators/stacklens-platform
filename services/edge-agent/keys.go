package main

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"sync"
	"time"
)

// Key rotation (plan §6 phase 4, hardening).
//
// Command signing key: the server publishes a chain of handovers, each signed by the previous key.
// The agent follows the chain from the key it pinned, verifying every link, so it never trusts a
// key the pinned one didn't vouch for.
//
// Device key: rotated after the server's maximum age or when an admin asks. The new key is
// provisional on the server until the agent confirms it with that key; the old key keeps working
// until then, so a lost answer or a crash can't lock the kiosk out.

// idMu guards the Identity fields that change at runtime (keys).
var idMu sync.RWMutex

type KeyHandover struct {
	Payload   string `json:"payload"`
	Signature string `json:"signature"`
}

type handoverBody struct {
	V            int    `json:"v"`
	Kind         string `json:"kind"`
	OldPublicKey string `json:"old_public_key"`
	NewPublicKey string `json:"new_public_key"`
	IssuedAt     string `json:"issued_at"`
}

func commandKey(id *Identity) string {
	idMu.RLock()
	defer idMu.RUnlock()
	return id.CommandPublicKey
}

func keyFingerprint(k string) string {
	if len(k) > 16 {
		return k[:16]
	}
	return k
}

// adoptHandovers moves the pinned command key along the signed chain. Returns true if it changed.
func (a *Agent) adoptHandovers(list []KeyHandover) bool {
	if len(list) == 0 {
		return false
	}
	pinned := commandKey(a.id)
	if pinned == "" {
		return false
	}
	changed := false
	for steps := 0; steps < len(list); steps++ {
		moved := false
		for _, h := range list {
			payload, err1 := base64.StdEncoding.DecodeString(h.Payload)
			sig, err2 := base64.StdEncoding.DecodeString(h.Signature)
			pub, err3 := base64.StdEncoding.DecodeString(pinned)
			if err1 != nil || err2 != nil || err3 != nil || len(pub) != ed25519.PublicKeySize {
				continue
			}
			var b handoverBody
			if json.Unmarshal(payload, &b) != nil || b.V != 1 || b.Kind != "command_key_handover" || b.OldPublicKey != pinned {
				continue
			}
			if !ed25519.Verify(ed25519.PublicKey(pub), payload, sig) {
				log.Printf("command key: handover from %s… has a bad signature; ignored", keyFingerprint(pinned))
				continue
			}
			if np, err := base64.StdEncoding.DecodeString(b.NewPublicKey); err != nil || len(np) != ed25519.PublicKeySize {
				continue
			}
			pinned, moved, changed = b.NewPublicKey, true, true
			break
		}
		if !moved {
			break
		}
	}
	if !changed {
		return false
	}
	idMu.Lock()
	old := a.id.CommandPublicKey
	a.id.CommandPublicKey = pinned
	err := saveIdentity(a.dataDir, a.id)
	if err != nil {
		a.id.CommandPublicKey = old // not saved → not adopted; try again next time
	}
	idMu.Unlock()
	if err != nil {
		log.Printf("command key: saving the new key failed: %v", err)
		return false
	}
	log.Printf("command key rotated: %s… → %s… (signed handover)", keyFingerprint(old), keyFingerprint(pinned))
	return true
}

// ---------- device key ----------

type rotateResponse struct {
	KeyID     string `json:"key_id"`
	DeviceKey string `json:"device_key"`
}

// maybeRotateDeviceKey rotates when asked or when the key is older than maxAgeDays, and finishes a
// rotation whose confirmation didn't get through.
func (a *Agent) maybeRotateDeviceKey(ctx context.Context, requested bool, maxAgeDays int) {
	idMu.RLock()
	pending := a.id.PrevKeyID != ""
	issued := a.id.KeyIssuedAt
	idMu.RUnlock()

	if pending {
		a.confirmDeviceKey(ctx)
		return
	}
	if issued == "" {
		// Agents enrolled before rotation existed: start the clock now.
		idMu.Lock()
		a.id.KeyIssuedAt = time.Now().UTC().Format(time.RFC3339)
		_ = saveIdentity(a.dataDir, a.id)
		idMu.Unlock()
		if !requested {
			return
		}
	}
	due := requested
	if t, err := time.Parse(time.RFC3339, issued); err == nil && maxAgeDays > 0 && time.Since(t) > time.Duration(maxAgeDays)*24*time.Hour {
		due = true
	}
	if !due {
		return
	}
	var out rotateResponse
	cctx, cancel := context.WithTimeout(ctx, stepTimeout*2)
	err := a.client.do(cctx, http.MethodPost, "/api/agent/rotate-key", map[string]any{}, &out)
	cancel()
	if err != nil || out.KeyID == "" || out.DeviceKey == "" {
		log.Printf("device key: rotation request failed (%v); the current key keeps working", err)
		return
	}
	// Save the new key (keeping the old one) before using it.
	idMu.Lock()
	prevID, prevKey := a.id.KeyID, a.id.DeviceKey
	a.id.PrevKeyID, a.id.PrevDeviceKey = prevID, prevKey
	a.id.KeyID, a.id.DeviceKey = out.KeyID, out.DeviceKey
	if err := saveIdentity(a.dataDir, a.id); err != nil {
		a.id.KeyID, a.id.DeviceKey, a.id.PrevKeyID, a.id.PrevDeviceKey = prevID, prevKey, "", ""
		idMu.Unlock()
		log.Printf("device key: saving the new key failed (%v); keeping the current key", err)
		return
	}
	idMu.Unlock()
	a.confirmDeviceKey(ctx)
}

// confirmDeviceKey confirms the new key with that key. On success the old key stops working on the
// server and is forgotten here. If the server no longer accepts the new key, go back to the old one.
func (a *Agent) confirmDeviceKey(ctx context.Context) {
	cctx, cancel := context.WithTimeout(ctx, stepTimeout*2)
	err := a.client.do(cctx, http.MethodPost, "/api/agent/rotate-key/confirm", map[string]any{}, nil)
	cancel()
	var ae *apiError
	idMu.Lock()
	defer idMu.Unlock()
	switch {
	case err == nil || (errors.As(err, &ae) && ae.Status == http.StatusConflict):
		a.id.PrevKeyID, a.id.PrevDeviceKey = "", ""
		a.id.KeyIssuedAt = time.Now().UTC().Format(time.RFC3339)
		if serr := saveIdentity(a.dataDir, a.id); serr != nil {
			log.Printf("device key: confirmed, but saving failed: %v", serr)
			return
		}
		log.Printf("device key rotated: now %s", a.id.KeyID)
	case errors.As(err, &ae) && ae.Status == http.StatusUnauthorized:
		// The provisional key expired before it was confirmed: the old key is still valid.
		a.id.KeyID, a.id.DeviceKey = a.id.PrevKeyID, a.id.PrevDeviceKey
		a.id.PrevKeyID, a.id.PrevDeviceKey = "", ""
		_ = saveIdentity(a.dataDir, a.id)
		log.Printf("device key: the new key wasn't accepted; back to %s, will rotate again later", a.id.KeyID)
	default:
		log.Printf("device key: confirmation didn't get through (%v); will retry", err)
	}
}
