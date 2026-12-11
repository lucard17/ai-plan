package main

// Bots as participants with a lead: the bot token (mint, verify, reissue, revoke), the `/plan token for|revoke @<bot>`
// decision, and the gateway (who, /whoami, the proxy's identity headers).

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin"
)

const (
	botUID    = "aaaaaaaaaaaaaaaaaaaaaaaaaa"
	leadUID   = "bbbbbbbbbbbbbbbbbbbbbbbbbb"
	callerUID = "cccccccccccccccccccccccccc"
	adminUID  = "dddddddddddddddddddddddddd"
	otherUID  = "eeeeeeeeeeeeeeeeeeeeeeeeee"
	ghostUID  = "ffffffffffffffffffffffffff"
	deadUID   = "gggggggggggggggggggggggggg"
	orphanUID = "hhhhhhhhhhhhhhhhhhhhhhhhhh"
)

// fakeBotAPI is the part of the plugin API the bot-token code uses (KV like fakeKV, users and bots by id and name); any
// other call panics (nil embedded interface).
type fakeBotAPI struct {
	plugin.API
	mu     sync.Mutex
	kv     map[string][]byte
	users  map[string]*model.User // by id
	byName map[string]*model.User // by lower-case username
	bots   map[string]*model.Bot  // by bot user id
}

func (f *fakeBotAPI) KVGet(k string) ([]byte, *model.AppError) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.kv[k], nil
}

func (f *fakeBotAPI) KVSetWithOptions(k string, v []byte, o model.PluginKVSetOptions) (bool, *model.AppError) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.kv == nil {
		f.kv = map[string][]byte{}
	}
	if o.Atomic && !bytes.Equal(f.kv[k], o.OldValue) {
		return false, nil
	}
	f.kv[k] = v
	return true, nil
}

func (f *fakeBotAPI) GetUser(id string) (*model.User, *model.AppError) {
	if u, ok := f.users[id]; ok {
		return u, nil
	}
	return nil, model.NewAppError("GetUser", "x", nil, "", http.StatusNotFound)
}

func (f *fakeBotAPI) GetUserByUsername(name string) (*model.User, *model.AppError) {
	if u, ok := f.byName[strings.ToLower(name)]; ok {
		return u, nil
	}
	return nil, model.NewAppError("GetUserByUsername", "x", nil, "", http.StatusNotFound)
}

func (f *fakeBotAPI) GetBot(id string, _ bool) (*model.Bot, *model.AppError) {
	if b, ok := f.bots[id]; ok {
		return b, nil
	}
	return nil, model.NewAppError("GetBot", "x", nil, "", http.StatusNotFound)
}

// newBotAPI: alice (the caller, a person) owns crm-bot; root another person; bob a third; sam a deactivated person;
// dead-bot is deactivated; plugin-bot belongs to sam, so an admin issuing for it gets the caller as lead.
func newBotAPI() *fakeBotAPI {
	u := func(id, name string, bot bool, del int64) *model.User {
		return &model.User{Id: id, Username: name, IsBot: bot, DeleteAt: del}
	}
	alice := u(callerUID, "alice", false, 0)
	root := u(adminUID, "root", false, 0)
	bob := u(otherUID, "bob", false, 0)
	sam := u(ghostUID, "sam", false, 1)
	crm := u(botUID, "crm-bot", true, 0)
	dead := u(deadUID, "dead-bot", true, 1)
	orphan := u(orphanUID, "plugin-bot", true, 0)
	return &fakeBotAPI{
		users: map[string]*model.User{
			alice.Id: alice, root.Id: root, bob.Id: bob, sam.Id: sam,
			crm.Id: crm, dead.Id: dead, orphan.Id: orphan,
		},
		byName: map[string]*model.User{
			"alice": alice, "root": root, "bob": bob, "sam": sam,
			"crm-bot": crm, "dead-bot": dead, "plugin-bot": orphan,
		},
		bots: map[string]*model.Bot{
			crm.Id:    {UserId: crm.Id, Username: "crm-bot", OwnerId: callerUID},
			dead.Id:   {UserId: dead.Id, Username: "dead-bot", OwnerId: callerUID},
			orphan.Id: {UserId: orphan.Id, Username: "plugin-bot", OwnerId: ghostUID},
		},
	}
}

func TestBotTokenRoundTripExpiry(t *testing.T) {
	kv := &fakeKV{}
	now := time.Unix(1_800_000_000, 0)
	tok, exp, err := mintBot(kv, botUID, leadUID, now)
	// the generation is bumped before signing, so the first token already carries gen 1
	if err != nil || !strings.HasPrefix(tok, "aiplan-bot."+botUID+"."+leadUID+".1.") || !exp.Equal(now.Add(botTTL)) {
		t.Fatal(tok, exp, err)
	}
	if b, l := verifyBot(kv, tok, now.Add(time.Hour)); b != botUID || l != leadUID {
		t.Fatal("a fresh token is not accepted:", b, l)
	}
	if _, l := verifyBot(kv, tok, now.Add(botTTL+time.Second)); l != "" {
		t.Fatal("an expired token is accepted")
	}
	// a person's token never verifies as a bot's, and a bot's never as a person's
	pt, _, err := mintCLI(kv, leadUID, now)
	if err != nil {
		t.Fatal(err)
	}
	if _, l := verifyBot(kv, pt, now); l != "" {
		t.Fatal("a person's token verifies as a bot's")
	}
	if verifyCLI(kv, tok, now) != "" {
		t.Fatal("a bot's token verifies as a person's")
	}
	// forged: another lead, another generation, another expiry, a cut signature, a page ticket's shape, the person's shape
	p := strings.Split(tok, ".")
	for _, bad := range []string{
		strings.Join([]string{p[0], p[1], otherUID, p[3], p[4], p[5]}, "."),
		strings.Join([]string{p[0], p[1], p[2], "2", p[4], p[5]}, "."), // another generation: the token's own is 1
		strings.Join([]string{p[0], p[1], p[2], p[3], "9999999999", p[5]}, "."),
		tok[:len(tok)-2], "aiplan." + botUID + ".1.x", "", "aiplan-bot.." + p[3] + "." + p[4] + "." + p[5],
		strings.Join([]string{p[0], p[1], p[2], p[3], p[4]}, "."),
	} {
		if _, l := verifyBot(kv, bad, now); l != "" {
			t.Errorf("accepted %q", bad)
		}
	}
	// the key survives: a second verify over the same KV data (a restart) accepts the token
	if b, l := verifyBot(&fakeKV{m: kv.m}, tok, now); b != botUID || l != leadUID {
		t.Fatal("the key did not survive")
	}
	// another store (another key): the token is foreign
	if _, l := verifyBot(&fakeKV{}, tok, now); l != "" {
		t.Fatal("a token signed with another key is accepted")
	}
}

func TestBotTokenReissueMovesLead(t *testing.T) {
	kv := &fakeKV{}
	now := time.Unix(1_800_000_000, 0)
	tok1, _, err := mintBot(kv, botUID, leadUID, now)
	if err != nil {
		t.Fatal(err)
	}
	if b, l := verifyBot(kv, tok1, now); b != botUID || l != leadUID {
		t.Fatal(b, l)
	}
	tok2, _, err := mintBot(kv, botUID, otherUID, now)
	if err != nil {
		t.Fatal(err)
	}
	if _, l := verifyBot(kv, tok1, now); l != "" {
		t.Fatal("the old token still works after a reissue")
	}
	if b, l := verifyBot(kv, tok2, now); b != botUID || l != otherUID {
		t.Fatal("the new token does not carry the new lead:", b, l)
	}
}

func TestBotTokenRevoke(t *testing.T) {
	kv := &fakeKV{}
	now := time.Unix(1_800_000_000, 0)
	tok, _, err := mintBot(kv, botUID, leadUID, now)
	if err != nil {
		t.Fatal(err)
	}
	if err := revokeCLI(kv, botUID); err != nil {
		t.Fatal(err)
	}
	if _, l := verifyBot(kv, tok, now); l != "" {
		t.Fatal("a revoked bot token is accepted")
	}
	tok2, _, err := mintBot(kv, botUID, leadUID, now)
	if err != nil {
		t.Fatal(err)
	}
	if b, l := verifyBot(kv, tok2, now); b != botUID || l != leadUID {
		t.Fatal("a token after revoke:", b, l)
	}
}

func TestDecideBotCmdIssue(t *testing.T) {
	api := newBotAPI()
	alice, root, bob := api.users[callerUID], api.users[adminUID], api.users[otherUID]
	crm, orphan := api.users[botUID], api.users[orphanUID]
	botCaller := &model.User{Id: botUID, Username: "crm-bot", IsBot: true}
	cases := []struct {
		name        string
		caller      *model.User
		admin       bool
		target      string
		leadName    string
		wantBot     *model.User
		wantLead    *model.User
		wantRefusal bool
	}{
		{"the owner gets his bot, the lead is the owner", alice, false, "crm-bot", "", crm, alice, false},
		{"@name works as well", alice, false, "@crm-bot", "", crm, alice, false},
		{"the owner may name themself as lead", alice, false, "crm-bot", "@alice", crm, alice, false},
		{"a non-owner non-admin is refused", bob, false, "crm-bot", "", nil, nil, true},
		{"a person is not a bot", alice, false, "alice", "", nil, nil, true},
		{"a deactivated bot is refused", alice, false, "dead-bot", "", nil, nil, true},
		{"an admin names another lead", root, true, "crm-bot", "bob", crm, bob, false},
		{"a non-admin naming another lead is refused", alice, false, "crm-bot", "bob", nil, nil, true},
		{"a deactivated lead is refused", root, true, "crm-bot", "sam", nil, nil, true},
		{"a bot is no lead", root, true, "crm-bot", "crm-bot", nil, nil, true},
		{"an admin for a bot whose owner is gone: the caller leads", root, true, "plugin-bot", "", orphan, root, false},
		{"a bot whose owner is gone, issued by a stranger: refused", bob, false, "plugin-bot", "", nil, nil, true},
		{"no name is refused", alice, false, "", "", nil, nil, true},
		{"a bot caller is refused", botCaller, false, "crm-bot", "", nil, nil, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			bot, lead, reason := decideBotCmd(api, "issue", tc.caller, tc.admin, tc.target, tc.leadName)
			if tc.wantRefusal {
				if reason == "" || bot != nil || lead != nil {
					t.Fatalf("want a refusal, got bot=%v lead=%v reason=%q", bot, lead, reason)
				}
				return
			}
			if reason != "" {
				t.Fatalf("refused: %s", reason)
			}
			if bot != tc.wantBot || lead != tc.wantLead {
				t.Fatalf("got bot=%v lead=%v, want bot=%v lead=%v", bot, lead, tc.wantBot, tc.wantLead)
			}
		})
	}
}

func TestDecideBotCmdRevoke(t *testing.T) {
	api := newBotAPI()
	cases := []struct {
		name        string
		caller      *model.User
		admin       bool
		target      string
		wantBot     *model.User
		wantRefusal bool
	}{
		{"the owner revokes", api.users[callerUID], false, "crm-bot", api.users[botUID], false},
		{"a plugin admin revokes", api.users[adminUID], true, "crm-bot", api.users[botUID], false},
		{"a stranger may not", api.users[otherUID], false, "crm-bot", nil, true},
		{"a deactivated bot's tokens can still be revoked", api.users[callerUID], false, "dead-bot", api.users[deadUID], false},
		{"a person is no bot", api.users[callerUID], false, "alice", nil, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			bot, lead, reason := decideBotCmd(api, "revoke", tc.caller, tc.admin, tc.target, "")
			if tc.wantRefusal {
				if reason == "" || bot != nil || lead != nil {
					t.Fatalf("want a refusal, got bot=%v lead=%v reason=%q", bot, lead, reason)
				}
				return
			}
			if reason != "" || bot != tc.wantBot || lead != nil {
				t.Fatalf("got bot=%v lead=%v reason=%q", bot, lead, reason)
			}
		})
	}
}

func TestSetBotActing(t *testing.T) {
	bot := &model.User{Id: botUID, Username: "crm-bot", FirstName: "CRM", LastName: "Bot", Email: "bot@example.test"}
	lead := &model.User{Id: leadUID, Username: "alice", FirstName: "Alice", LastName: "Doe", Email: "alice@example.test"}
	h := http.Header{}
	setBotActing(h, bot, lead)
	if h.Get("x-acting-user-id") != botUID || h.Get("x-acting-user-name") != "CRM%20Bot" || h.Get("x-acting-user-email") != "bot@example.test" {
		t.Fatal(h)
	}
	if h.Get("x-acting-roles") != "bot" {
		t.Fatal("a bot's roles must be exactly bot:", h.Get("x-acting-roles"))
	}
	if h.Get("x-acting-lead-id") != leadUID || h.Get("x-acting-lead-name") != "Alice%20Doe" || h.Get("x-acting-lead-email") != "alice@example.test" {
		t.Fatal(h)
	}
	// a bot in PlanAdmins is never admin: setBotActing never consults the configuration (setActing would say admin)
	c := configuration{adminIDs: map[string]bool{botUID: true}}
	h2 := http.Header{}
	setActing(h2, bot, c)
	if h2.Get("x-acting-roles") != "admin" {
		t.Fatal(h2)
	}
	setBotActing(h2, bot, lead)
	if h2.Get("x-acting-roles") != "bot" {
		t.Fatal("a bot in PlanAdmins got:", h2.Get("x-acting-roles"))
	}
}

func TestWho(t *testing.T) {
	api := newBotAPI()
	p := &Plugin{}
	p.SetAPI(api)
	now := time.Unix(1_800_000_000, 0)
	botTok, _, err := mintBot(api, botUID, leadUID, now)
	if err != nil {
		t.Fatal(err)
	}
	cliTok, _, err := mintCLI(api, callerUID, now)
	if err != nil {
		t.Fatal(err)
	}
	req := func(headers map[string]string) *http.Request {
		r := httptest.NewRequest("GET", "/plan/api/questions", strings.NewReader(""))
		for k, v := range headers {
			r.Header.Set(k, v)
		}
		return r
	}
	if b, how, l := p.who(req(map[string]string{"Authorization": "Bearer " + botTok})); b != botUID || how != "bot" || l != leadUID {
		t.Fatal(b, how, l)
	}
	if b, how, l := p.who(req(map[string]string{"Authorization": "Bearer " + cliTok})); b != callerUID || how != "cli" || l != "" {
		t.Fatal(b, how, l)
	}
	if b, how, l := p.who(req(map[string]string{"Mattermost-User-Id": callerUID})); b != callerUID || how != "mattermost" || l != "" {
		t.Fatal(b, how, l)
	}
	if b, how, l := p.who(req(map[string]string{"Authorization": "Bearer " + botTok[:len(botTok)-2]})); b != "" || how != "" || l != "" {
		t.Fatal(b, how, l)
	}
	if b, how, l := p.who(req(nil)); b != "" || how != "" || l != "" {
		t.Fatal(b, how, l)
	}
}

func TestWhoamiBot(t *testing.T) {
	api := newBotAPI()
	p := &Plugin{}
	p.SetAPI(api)
	// the lead is alice, the bot's owner: the fake knows her by callerUID (leadUID names no user here)
	tok, _, err := mintBot(api, botUID, callerUID, time.Unix(1_800_000_000, 0))
	if err != nil {
		t.Fatal(err)
	}
	call := func(tok string) (int, map[string]any) {
		r := httptest.NewRequest("GET", "/whoami", strings.NewReader(""))
		if tok != "" {
			r.Header.Set("Authorization", "Bearer "+tok)
		}
		w := httptest.NewRecorder()
		p.ServeHTTP(nil, w, r)
		var v map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &v)
		return w.Code, v
	}
	code, v := call(tok)
	if code != 200 {
		t.Fatal(code, v)
	}
	if v["bot"] != true || v["via"] != "bot" || v["admin"] != false || v["id"] != botUID || v["username"] != "crm-bot" {
		t.Fatal(v)
	}
	lead, _ := v["lead"].(map[string]any)
	if lead == nil || lead["id"] != callerUID || lead["username"] != "alice" {
		t.Fatal(v)
	}
	// a deactivated lead, then a deactivated bot: 401; no token: 401
	api.users[callerUID].DeleteAt = 1
	if code, _ := call(tok); code != 401 {
		t.Fatal("an inactive lead:", code)
	}
	api.users[callerUID].DeleteAt = 0
	api.users[botUID].DeleteAt = 1
	if code, _ := call(tok); code != 401 {
		t.Fatal("an inactive bot:", code)
	}
	api.users[botUID].DeleteAt = 0
	if code, _ := call(""); code != 401 {
		t.Fatal("no token:", code)
	}
	// a bot by its own Mattermost session (not the token) stays refused
	r := httptest.NewRequest("GET", "/whoami", strings.NewReader(""))
	r.Header.Set("Mattermost-User-Id", botUID)
	w := httptest.NewRecorder()
	p.ServeHTTP(nil, w, r)
	if w.Code != 401 {
		t.Fatal("a bot session:", w.Code)
	}
}

// two issues for one bot: only the later token is valid (the generation each one signs is the one its own bump set)
func TestMintBotOnlyLatestValid(t *testing.T) {
	api := newBotAPI()
	now := time.Unix(1_800_000_000, 0)
	t1, _, err1 := mintBot(api, botUID, callerUID, now)
	t2, _, err2 := mintBot(api, botUID, adminUID, now)
	if err1 != nil || err2 != nil {
		t.Fatal(err1, err2)
	}
	if b, _ := verifyBot(api, t1, now); b != "" {
		t.Fatal("the earlier token is still valid")
	}
	if b, l := verifyBot(api, t2, now); b != botUID || l != adminUID {
		t.Fatal("the later token:", b, l)
	}
}

func TestProxyBotHeaders(t *testing.T) {
	var mu sync.Mutex
	var got http.Header
	hits := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		hits++
		got = r.Header.Clone()
		mu.Unlock()
		w.WriteHeader(200)
	}))
	defer srv.Close()
	api := newBotAPI()
	p := &Plugin{}
	p.SetAPI(api)
	p.mu.Lock()
	p.cfg = configuration{PlanURL: srv.URL + "/", ServiceKey: strings.Repeat("k", 32), adminIDs: map[string]bool{botUID: true}} // the bot is in PlanAdmins
	p.mu.Unlock()
	// the lead is alice, the bot's owner: the fake knows her by callerUID (leadUID names no user here)
	tok, _, err := mintBot(api, botUID, callerUID, time.Unix(1_800_000_000, 0))
	if err != nil {
		t.Fatal(err)
	}
	call := func(tok string) int {
		r := httptest.NewRequest("GET", "/plan/api/questions", strings.NewReader(""))
		if tok != "" {
			r.Header.Set("Authorization", "Bearer "+tok)
		}
		r.Header.Set("x-acting-user-id", "evil") // a client-sent identity: stripped by the gateway
		w := httptest.NewRecorder()
		p.proxy(w, r)
		return w.Code
	}
	if code := call(tok); code != 200 {
		t.Fatal(code)
	}
	mu.Lock()
	h := got
	mu.Unlock()
	if h.Get("x-acting-roles") != "bot" {
		t.Fatal("a bot in PlanAdmins got:", h.Get("x-acting-roles"))
	}
	if h.Get("x-acting-user-id") != botUID || h.Get("x-acting-user-name") != "crm-bot" {
		t.Fatal(h)
	}
	if h.Get("x-acting-lead-id") != callerUID || h.Get("x-acting-lead-name") != "alice" || h.Get("x-acting-lead-email") != "" {
		t.Fatal(h)
	}
	if h.Get("x-service-key") != p.config().ServiceKey {
		t.Fatal(h)
	}
	if h.Get("x-acting-user-id") == "evil" {
		t.Fatal("a client-sent identity got through")
	}
	// an inactive lead, then an inactive bot: 401, not proxied
	api.users[callerUID].DeleteAt = 1
	mu.Lock()
	before := hits
	mu.Unlock()
	if code := call(tok); code != 401 {
		t.Fatal("an inactive lead:", code)
	}
	mu.Lock()
	after := hits
	mu.Unlock()
	if after != before {
		t.Fatal("an inactive lead was proxied")
	}
	api.users[callerUID].DeleteAt = 0
	api.users[botUID].DeleteAt = 1
	if code := call(tok); code != 401 {
		t.Fatal("an inactive bot:", code)
	}
}
