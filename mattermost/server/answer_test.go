package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin"
)

func ctx(js string) map[string]any {
	var m map[string]any
	if err := json.Unmarshal([]byte(js), &m); err != nil {
		panic(err)
	}
	return m
}

func TestParseAnswer(t *testing.T) {
	a, err := parseAnswer(ctx(`{"v":1,"q":"hash/Q-3","part":2,"option":1}`))
	if err != nil || a.Plan != "hash" || a.N != "3" || a.Part != 2 || a.Option != 1 || a.Q != "hash/Q-3" {
		t.Fatalf("got %+v %v", a, err)
	}
	for _, bad := range []string{
		`{"q":"hash/Q-3","part":1,"option":1}`,       // no version
		`{"v":2,"q":"hash/Q-3","part":1,"option":1}`, // unknown version
		`{"v":1,"q":"hash/q-3","part":1,"option":1}`, // not a question address
		`{"v":1,"q":"../x/Q-3","part":1,"option":1}`, // path in the plan name
		`{"v":1,"q":"hash/Q-3/answer","part":1,"option":1}`,
		`{"v":1,"q":"hash/Q-3","option":1}`,            // no part
		`{"v":1,"q":"hash/Q-3","part":0,"option":1}`,   // part from 1
		`{"v":1,"q":"hash/Q-3","part":1,"option":1.5}`, // not an integer
		`{"v":1,"q":"hash/Q-3","part":"1","option":1}`, // not a number
	} {
		if _, err := parseAnswer(ctx(bad)); err == nil {
			t.Errorf("accepted %s", bad)
		}
	}
}

func TestAnswerBody(t *testing.T) {
	got := string(answerBody(answerCtx{Part: 2, Option: 3}))
	if got != `{"parts":[{"n":2,"options":[3]}]}` {
		t.Fatal(got)
	}
}

func TestMergeMarkKeepsOtherPropsAndParts(t *testing.T) {
	props := model.StringInterface{
		"aimost_ask":     map[string]any{"ref": "hash/Q-3"},
		"agent":          "x",
		"aimost_answers": map[string]any{"1": map[string]any{"option": 2.0, "user_id": "u0"}},
	}
	u := &model.User{Id: "u1", Username: "alice"}
	at := time.UnixMilli(1700000000123)
	out := mergeMark(props, "aimost", answerCtx{Part: 2, Option: 1}, u, at)
	if out["agent"] != "x" || out["aimost_ask"] == nil {
		t.Fatal("other props lost")
	}
	marks := out["aimost_answers"].(map[string]any)
	if _, ok := marks["1"]; !ok {
		t.Fatal("the other part's mark lost")
	}
	m := marks["2"].(map[string]any)
	if m["option"] != 1 || m["by"] != "alice" || m["user_id"] != "u1" || m["at"] != int64(1700000000123) || m["done"] != "ai-plan" {
		t.Fatalf("mark %v", m)
	}
	if len(props["aimost_answers"].(map[string]any)) != 1 {
		t.Fatal("the input props were changed")
	}
}

func TestAskRefAndPrefix(t *testing.T) {
	p := model.StringInterface{"chat_ask": map[string]any{"ref": "hash/Q-3"}}
	if askRef(p, "chat") != "hash/Q-3" || askRef(p, "aimost") != "" {
		t.Fatal("askRef")
	}
	for in, want := range map[string]string{"": "aimost", "chat": "chat", "Bad-1": "aimost", "a b": "aimost"} {
		if got := (configuration{AnswerPrefix: in}).prefix(); got != want {
			t.Errorf("prefix(%q) = %q", in, got)
		}
	}
}

func TestPlanCallSendsTheGatewayHeadersAsThePerson(t *testing.T) {
	var got *http.Request
	var body string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r
		b, _ := io.ReadAll(r.Body)
		body = string(b)
		w.WriteHeader(403)
		_, _ = w.Write([]byte(`{"error":{"code":"forbidden","message":"no rights: answer"}}`))
	}))
	defer srv.Close()
	p := &Plugin{}
	c := configuration{PlanURL: srv.URL + "/", ServiceKey: strings.Repeat("k", 32)}
	u := &model.User{Id: "u1", Username: "alice", FirstName: "Alice", LastName: "Doe", Email: "alice@example.test", Locale: "ru", Roles: "system_user"}
	code, b, err := p.planCall(c, u, "POST", "/api/plans/hash/questions/Q-3/answer", answerBody(answerCtx{Part: 1, Option: 2}))
	if err != nil || code != 403 {
		t.Fatal(code, err)
	}
	if got.URL.Path != "/api/plans/hash/questions/Q-3/answer" || body != `{"parts":[{"n":1,"options":[2]}]}` {
		t.Fatal(got.URL.Path, body)
	}
	h := got.Header
	if h.Get("x-service-key") != c.ServiceKey || h.Get("x-acting-user-id") != "u1" || h.Get("x-acting-user-name") != "Alice%20Doe" ||
		h.Get("x-acting-user-email") != "alice@example.test" || h.Get("x-acting-user-locale") != "ru" || h.Get("x-acting-roles") != "" ||
		h.Get("x-plan-via") != "chat" {
		t.Fatalf("headers %v", h)
	}
	if planError(code, b) != "no rights: answer" || planError(500, []byte("x")) != "aiplan answered 500" {
		t.Fatal("planError")
	}
	if _, _, err := p.planCall(configuration{PlanURL: srv.URL}, u, "POST", "/x", nil); err == nil {
		t.Fatal("no key: must refuse")
	}
}

func TestOwnButtonAndHasMark(t *testing.T) {
	props := model.StringInterface{}
	_ = json.Unmarshal([]byte(`{"aimost_ask":{"ref":"hash/Q-3","parts":[
		{"actions":[{"id":"p1s1","integration":{"url":"/plugins/ai-plan/actions/answer","context":{"v":1,"q":"hash/Q-3","part":1,"option":1}}}]},
		{"actions":[{"id":"p2s1","integration":{"url":"/plugins/ai-plan/actions/answer","context":{"v":1,"q":"hash/Q-3","part":2,"option":2}}}]}]},
		"aimost_answers":{"2":{"option":2,"done":"ai-plan"},"1":{"option":1}}}`), &props)
	a := func(q string, part, opt int) answerCtx {
		c, err := parseAnswer(map[string]any{"v": 1.0, "q": q, "part": float64(part), "option": float64(opt)})
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	if !ownButton(props, "aimost", a("hash/Q-3", 1, 1)) || !ownButton(props, "aimost", a("hash/Q-3", 2, 2)) {
		t.Fatal("own buttons not found")
	}
	for _, x := range []answerCtx{a("hash/Q-3", 1, 2), a("hash/Q-3", 3, 1), a("hash/Q-4", 1, 1)} {
		if ownButton(props, "aimost", x) {
			t.Errorf("not a button of the post: %+v", x)
		}
	}
	if ownButton(props, "chat", a("hash/Q-3", 1, 1)) {
		t.Error("another prefix")
	}
	if !hasMark(props, "aimost", a("hash/Q-3", 2, 2)) || hasMark(props, "aimost", a("hash/Q-3", 2, 1)) || hasMark(props, "aimost", a("hash/Q-3", 1, 1)) {
		t.Error("hasMark: only a done mark with the same option")
	}
}

// fakeAnswerAPI is the part of the plugin API answerCheck uses; any other call panics (nil embedded interface).
type fakeAnswerAPI struct {
	plugin.API
	posts map[string]*model.Post
	canRd bool
	kv    map[string][]byte
}

func (f fakeAnswerAPI) GetPost(id string) (*model.Post, *model.AppError) {
	if p, ok := f.posts[id]; ok {
		return p, nil
	}
	return nil, model.NewAppError("GetPost", "x", nil, "", http.StatusNotFound)
}
func (f fakeAnswerAPI) HasPermissionToChannel(string, string, *model.Permission) bool { return f.canRd }
func (f fakeAnswerAPI) KVGet(k string) ([]byte, *model.AppError)                      { return f.kv[k], nil }

func TestAnswerCheck(t *testing.T) {
	post := strings.Repeat("a", 26)
	api := fakeAnswerAPI{posts: map[string]*model.Post{post: {Id: post, ChannelId: "c"}}, canRd: true,
		kv: map[string][]byte{answerRecKey(post, 1): []byte(`{"user_id":"u9","option":2,"q":"hash/Q-3"}`)}}
	call := func(api fakeAnswerAPI, uid, method, q string) (int, string) {
		p := &Plugin{}
		p.SetAPI(api)
		r := httptest.NewRequest(method, "/answer?"+q, nil)
		if uid != "" {
			r.Header.Set("Mattermost-User-Id", uid)
		}
		w := httptest.NewRecorder()
		p.answerCheck(w, r)
		return w.Code, strings.TrimSpace(w.Body.String())
	}
	if c, b := call(api, "bot", "GET", "post="+post+"&part=1"); c != 200 || !strings.Contains(b, `"recorded":true`) || !strings.Contains(b, `"user_id":"u9"`) || !strings.Contains(b, `"q":"hash/Q-3"`) {
		t.Fatalf("recorded part: %d %s", c, b)
	}
	for name, q := range map[string]string{"another part": "post=" + post + "&part=2", "bad part": "post=" + post + "&part=0", "bad post": "post=x&part=1", "no post": "post=" + strings.Repeat("b", 26) + "&part=1"} {
		if c, b := call(api, "bot", "GET", q); c != 200 || !strings.Contains(b, `"recorded":false`) {
			t.Errorf("%s: %d %s", name, c, b)
		}
	}
	api.canRd = false
	if c, b := call(api, "bot", "GET", "post="+post+"&part=1"); c != 200 || !strings.Contains(b, `"recorded":false`) {
		t.Errorf("caller cannot read the channel: %d %s", c, b)
	}
	if c, _ := call(api, "", "GET", "post="+post+"&part=1"); c != 401 {
		t.Errorf("no session: %d", c)
	}
	if c, _ := call(api, "bot", "POST", "post="+post+"&part=1"); c != 401 {
		t.Errorf("wrong method: %d", c)
	}
}

// a KV that keeps what recordAnswer writes, honoring the "only if absent" option
type memKV struct {
	plugin.API
	m map[string][]byte
}

func (k memKV) KVSetWithOptions(key string, v []byte, o model.PluginKVSetOptions) (bool, *model.AppError) {
	if _, has := k.m[key]; o.Atomic && o.OldValue == nil && has {
		return false, nil
	}
	k.m[key] = v
	return true, nil
}

func TestRecordAnswerRepeatPressKeepsTheFirstAnswerer(t *testing.T) {
	kv := memKV{m: map[string][]byte{}}
	p := &Plugin{}
	p.SetAPI(kv)
	a := answerCtx{Plan: "hash", N: "3", Q: "hash/Q-3", Part: 1, Option: 2}
	if err := p.recordAnswer("p1", a, "alice", true); err != nil {
		t.Fatal(err)
	}
	if err := p.recordAnswer("p1", a, "bob", false); err != nil { // a repeat press: aiplan already held the answer
		t.Fatal(err)
	}
	if got := string(kv.m[answerRecKey("p1", 1)]); !strings.Contains(got, `"alice"`) || strings.Contains(got, "bob") {
		t.Fatalf("a repeat press changed the record: %s", got)
	}
	if err := p.recordAnswer("p1", a, "bob", true); err != nil { // a new answer aiplan took
		t.Fatal(err)
	}
	if got := string(kv.m[answerRecKey("p1", 1)]); !strings.Contains(got, `"bob"`) {
		t.Fatalf("a fresh answer did not replace the record: %s", got)
	}
}
