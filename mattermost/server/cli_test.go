package main

import (
	"bytes"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/mattermost/mattermost/server/public/model"
)

type fakeKV struct {
	mu sync.Mutex
	m  map[string][]byte
}

func (f *fakeKV) KVGet(k string) ([]byte, *model.AppError) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.m[k], nil
}

func (f *fakeKV) KVSetWithOptions(k string, v []byte, o model.PluginKVSetOptions) (bool, *model.AppError) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.m == nil {
		f.m = map[string][]byte{}
	}
	if o.Atomic && !bytes.Equal(f.m[k], o.OldValue) {
		return false, nil
	}
	f.m[k] = v
	return true, nil
}

const uid = "abcdefghijklmnopqrstuvwxyz"

func TestCLITokenRoundTripExpiryRevoke(t *testing.T) {
	kv := &fakeKV{}
	now := time.Unix(1_800_000_000, 0)
	tok, exp, err := mintCLI(kv, uid, now)
	if err != nil || !strings.HasPrefix(tok, "aiplan-cli."+uid+".0.") || !exp.Equal(now.Add(cliTTL)) {
		t.Fatal(tok, exp, err)
	}
	if verifyCLI(kv, tok, now.Add(time.Hour)) != uid {
		t.Fatal("a fresh token is not accepted")
	}
	if verifyCLI(kv, tok, now.Add(cliTTL+time.Second)) != "" {
		t.Fatal("an expired token is accepted")
	}
	// forged: another user, another expiry, another generation, a cut signature, a page ticket's shape
	p := strings.Split(tok, ".")
	for _, bad := range []string{
		strings.Join([]string{p[0], "bbbbbbbbbbbbbbbbbbbbbbbbbb", p[2], p[3], p[4]}, "."),
		strings.Join([]string{p[0], p[1], p[2], "9999999999", p[4]}, "."),
		strings.Join([]string{p[0], p[1], "1", p[3], p[4]}, "."),
		tok[:len(tok)-2], "aiplan." + uid + ".1.x", "", "aiplan-cli.." + p[2] + "." + p[3] + "." + p[4],
	} {
		if verifyCLI(kv, bad, now) != "" {
			t.Errorf("accepted %q", bad)
		}
	}
	// the key survives: a second mint/verify with the same store (a restart) accepts the old token
	if verifyCLI(&fakeKV{m: kv.m}, tok, now) != uid {
		t.Fatal("the key did not survive")
	}
	if err := revokeCLI(kv, uid); err != nil {
		t.Fatal(err)
	}
	if verifyCLI(kv, tok, now) != "" {
		t.Fatal("a revoked token is accepted")
	}
	tok2, _, _ := mintCLI(kv, uid, now)
	if !strings.HasPrefix(tok2, "aiplan-cli."+uid+".1.") || verifyCLI(kv, tok2, now) != uid {
		t.Fatal("a token after revoke")
	}
	// another store (another key): the token is foreign
	if verifyCLI(&fakeKV{}, tok2, now) != "" {
		t.Fatal("a token signed with another key is accepted")
	}
}

func TestCLISecretIsCreatedOnce(t *testing.T) {
	kv := &fakeKV{}
	a, err := cliSecret(kv)
	b, _ := cliSecret(kv)
	if err != nil || len(a) != 32 || !bytes.Equal(a, b) {
		t.Fatal("the key changes")
	}
}

func TestPlanAdminsByID(t *testing.T) {
	c := configuration{PlanAdmins: " alice, @Bob_Smith ,,carol"}
	if got := strings.Join(c.adminNames(), ","); got != "alice,bob_smith,carol" {
		t.Fatal(got)
	}
	c.adminIDs = map[string]bool{uid: true}
	if !c.isAdmin(&model.User{Id: uid, Username: "renamed", Roles: "system_user"}) {
		t.Error("the listed user, renamed: still an admin (by id)")
	}
	if c.isAdmin(&model.User{Id: "bbbbbbbbbbbbbbbbbbbbbbbbbb", Username: "bob_smith", Roles: "system_user"}) {
		t.Error("someone who took a listed username: not an admin")
	}
	if !(configuration{}).isAdmin(&model.User{Roles: "system_user system_admin"}) {
		t.Error("a system admin is an admin")
	}
	h := http.Header{}
	setActing(h, &model.User{Id: uid, Username: "x", Roles: "system_user"}, c)
	if h.Get("x-acting-roles") != "admin" {
		t.Fatal(h)
	}
}

func TestDamagedSecretIsAnError(t *testing.T) {
	if _, err := cliSecret(&fakeKV{m: map[string][]byte{cliSecretKey: []byte("short")}}); err == nil {
		t.Fatal("a damaged key is used")
	}
}
