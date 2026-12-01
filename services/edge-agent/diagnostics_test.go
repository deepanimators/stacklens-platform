package main

import (
	"strings"
	"testing"
)

func TestRedact(t *testing.T) {
	cases := []struct {
		in       string
		mustLose []string
		mustKeep []string
	}{
		{"2026-12-01 10:30:45 ERROR Payment failed for card 4111 1111 1111 1111 (declined)", []string{"4111"}, []string{"2026-12-01 10:30:45", "declined"}},
		{"card=4111-1111-1111-1111 amount=1250", []string{"4111"}, []string{"amount=1250"}},
		{"pan 5500005555555559", []string{"5500005555555559"}, nil},
		{"track %B4111111111111111^DOE/JOHN^2512101?", []string{"4111111111111111", "DOE/JOHN"}, nil},
		{"receipt emailed to jane.doe@example.com", []string{"jane.doe@example.com"}, []string{"receipt emailed to"}},
		{"customer phone +44 131 659 0000", []string{"659 0000"}, nil},
		{"cvv=123 pin: 4321 password=\"hunter 2\" api_key=abc123", []string{"123 ", "4321", "hunter", "abc123"}, []string{"cvv=", "pin:"}},
		{"Authorization: Bearer eyJhbGciOi.payload.sig", []string{"eyJhbGciOi"}, nil},
		{"order 1042 printed in 830 ms", nil, []string{"order 1042 printed in 830 ms"}},
	}
	for _, c := range cases {
		out, _ := redact(c.in)
		for _, s := range c.mustLose {
			if strings.Contains(out, s) {
				t.Errorf("redact(%q) = %q, still contains %q", c.in, out, s)
			}
		}
		for _, s := range c.mustKeep {
			if !strings.Contains(out, s) {
				t.Errorf("redact(%q) = %q, lost %q", c.in, out, s)
			}
		}
	}
}
