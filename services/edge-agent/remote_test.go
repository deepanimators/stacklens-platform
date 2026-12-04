package main

import "testing"

func TestLoopbackTarget(t *testing.T) {
	for _, ok := range []string{"127.0.0.1:5900", "localhost:5900", "[::1]:5900", "127.0.0.2:3389"} {
		if err := loopbackTarget(ok); err != nil {
			t.Errorf("%s refused: %v", ok, err)
		}
	}
	for _, bad := range []string{"10.0.0.5:5900", "0.0.0.0:5900", "kiosk.local:5900", "127.0.0.1", "", "example.com:443"} {
		if loopbackTarget(bad) == nil {
			t.Errorf("%s allowed", bad)
		}
	}
}
