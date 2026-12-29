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
		`{"v":1,"q":"hash/Q-3","option":1}`,                        // no part
		`{"v":1,"q":"hash/Q-3","part":0,"option":1}`,               // part from 1
		`{"v":1,"q":"hash/Q-3","part":1,"option":1.5}`,             // not an integer
		`{"v":1,"q":"hash/Q-3","part":"1","option":1}`,             // not a number
		`{"v":1,"q":"hash/Q-3","part":1,"custom":true,"option":1}`, // an option and a custom answer
		`{"v":1,"q":"hash/Q-3","custom":true}`,                     // no part
	} {
		if _, err := parseAnswer(ctx(bad)); err == nil {
			t.Errorf("accepted %s", bad)
		}
	}
}

func TestParseAnswerCustom(t *testing.T) {
	a, err := parseAnswer(ctx(`{"v":1,"q":"hash/Q-3","part":2,"custom":true}`))
	if err != nil || !a.Custom || a.Plan != "hash" || a.N != "3" || a.Part != 2 || a.Option != 0 || a.Q != "hash/Q-3" {
		t.Fatalf("got %+v %v", a, err)
	}
	if a, _ := parseAnswer(ctx(`{"v":1,"q":"hash/Q-3","part":1,"option":2}`)); a.Custom || a.Option != 2 {
		t.Fatalf("an option button is not custom: %+v", a)
	}
}

func TestAnswerBody(t *testing.T) {
	got := string(answerBody(answerCtx{Part: 2, Option: 3}))
	if got != `{"parts":[{"n":2,"options":[3]}]}` {
		t.Fatal(got)
	}
	if got := string(answerTextBody(answerCtx{Part: 2, Custom: true}, "своими словами")); got != `{"parts":[{"n":2,"text":"своими словами"}]}` {
		t.Fatal(got)
	}
}

func TestMergeMarkTextAndHasMark(t *testing.T) {
	u := &model.User{Id: "u1", Username: "alice"}
	at := time.UnixMilli(1700000000123)
	a := answerCtx{Part: 1, Custom: true}
	out := mergeMark(model.StringInterface{}, "chat", a, "своими словами", u, at)
	m := out["chat_answers"].(map[string]any)["1"].(map[string]any)
	if m["text"] != "своими словами" || m["by"] != "alice" || m["user_id"] != "u1" || m["done"] != doneID || m["at"] != int64(1700000000123) {
		t.Fatalf("text mark %v", m)
	}
	if _, has := m["option"]; has {
		t.Fatal("a text mark carries no option")
	}
	if !hasMark(out, "chat", a, "своими словами") || hasMark(out, "chat", a, "другой текст") || hasMark(out, "chat", answerCtx{Part: 1, Option: 1}, "") {
		t.Fatal("hasMark: a text mark is compared by the text")
	}
}

func TestAnsweredCard(t *testing.T) {
	post := &model.Post{Message: "@ann 🗂 for @ops\n❓ Which one?\n_Answered 0 of 1._"}
	props := model.StringInterface{}
	if err := json.Unmarshal([]byte(`{"chat_ask":{"context":"Which one?","parts":[{"title":"Which one?","text":"","options":["Postgres","SQLite"],"explain":["the usual","a file"],"actions":[
		{"id":"p1s1","type":"button","name":"Postgres","integration":{"url":"/plugins/ai-plan/actions/answer","context":{"v":1,"q":"hash/Q-3","part":1,"option":1}}},
		{"id":"p1s2","type":"button","name":"SQLite","integration":{"url":"/plugins/ai-plan/actions/answer","context":{"v":1,"q":"hash/Q-3","part":1,"option":2}}},
		{"id":"p1s3","type":"button","name":"✍️ own answer","integration":{"url":"/plugins/ai-plan/actions/answer","context":{"v":1,"q":"hash/Q-3","part":1,"custom":true}}}]}]},
		"attachments":[{"title":"Which one?","text":"","actions":[{"id":"p1s1"}]},{"text":"","actions":[{"id":"decline"}]}]}`), &props); err != nil {
		t.Fatal(err)
	}
	u := &model.User{Id: "u1", Username: "ann"}
	// an option: ✅ with its meaning, no buttons, the head line kept, "✅ <context>" then the part line, the extra buttons gone
	p2 := mergeMark(props, "chat", answerCtx{Part: 1, Option: 2}, "", u, time.UnixMilli(1700000000123))
	msg, atts, ok := answeredCard(post.Message, p2, "chat")
	wantMsg := "@ann 🗂 for @ops\n✅ Which one?\nWhich one? → **SQLite** — @ann" // the meaning is in the attachment, not in the message line
	if !ok || msg != wantMsg {
		t.Fatalf("message:\n%q\nwant\n%q", msg, wantMsg)
	}
	if len(atts) != 1 {
		t.Fatalf("attachments: %v", atts)
	}
	att := atts[0].(map[string]any)
	if att["text"] != "✅ **SQLite** — a file · @ann" || att["actions"] != nil || att["title"] != "Which one?" {
		t.Fatalf("attachment: %v", att)
	}
	// one's own text: «…» instead of a label
	p3 := mergeMark(props, "chat", answerCtx{Part: 1, Custom: true}, "ни то, ни другое", u, time.UnixMilli(1700000000123))
	msg, atts, _ = answeredCard(post.Message, p3, "chat")
	if msg != "@ann 🗂 for @ops\n✅ Which one?\nWhich one? → **«ни то, ни другое»** — @ann" || atts[0].(map[string]any)["text"] != "✅ **«ни то, ни другое»** — @ann" {
		t.Fatalf("text answer: %q %v", msg, atts)
	}
	// another prefix is not ai-most's card
	if _, _, ok := answeredCard(post.Message, p2, "aimost"); ok {
		t.Fatal("another prefix: the card must be left as it is")
	}
}

func TestAnsweredCardPartialLeftAsItIs(t *testing.T) {
	post := &model.Post{Message: "@u 🗂 for @ops\n❓ Context\n_Answered 0 of 2._"}
	props := model.StringInterface{}
	if err := json.Unmarshal([]byte(`{"chat_ask":{"context":"Context","parts":[
		{"title":"A","text":"first?","options":["a1","a2"]},
		{"title":"B","text":"second?","options":["b1","b2"]}]},
		"attachments":[{"title":"Question 1 of 2: A","text":"first?"},{"title":"Question 2 of 2: B","text":"second?"},{"text":"","actions":[{"id":"decline"}]}]}`), &props); err != nil {
		t.Fatal(err)
	}
	u := &model.User{Id: "u1", Username: "ann"}
	p := mergeMark(props, "chat", answerCtx{Part: 1, Option: 1}, "", u, time.UnixMilli(1))
	if _, _, ok := answeredCard(post.Message, p, "chat"); ok {
		t.Fatal("a partly answered card must be left as it is: the bridge draws it and keeps its own operations on it")
	}
	// a mark not put by this plugin (no done) is not drawn
	p2 := mergeMark(props, "chat", answerCtx{Part: 2, Option: 1}, "", u, time.UnixMilli(1))
	p2["chat_answers"].(map[string]any)["2"].(map[string]any)["done"] = "someone"
	if _, _, ok := answeredCard(post.Message, p2, "chat"); ok {
		t.Fatal("a mark without this plugin's done is not an answer")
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
	out := mergeMark(props, "aimost", answerCtx{Part: 2, Option: 1}, "", u, at)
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
	if !hasMark(props, "aimost", a("hash/Q-3", 2, 2), "") || hasMark(props, "aimost", a("hash/Q-3", 2, 1), "") || hasMark(props, "aimost", a("hash/Q-3", 1, 1), "") {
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
	if err := p.recordAnswer("p1", a, "alice", "", true); err != nil {
		t.Fatal(err)
	}
	if err := p.recordAnswer("p1", a, "bob", "", false); err != nil { // a repeat press: aiplan already held the answer
		t.Fatal(err)
	}
	if got := string(kv.m[answerRecKey("p1", 1)]); !strings.Contains(got, `"alice"`) || strings.Contains(got, "bob") {
		t.Fatalf("a repeat press changed the record: %s", got)
	}
	if err := p.recordAnswer("p1", a, "bob", "", true); err != nil { // a new answer aiplan took
		t.Fatal(err)
	}
	if got := string(kv.m[answerRecKey("p1", 1)]); !strings.Contains(got, `"bob"`) {
		t.Fatalf("a fresh answer did not replace the record: %s", got)
	}
}

// fakeActionAPI is the plugin API of the answer action and the own-answer dialog: users, the question post, the KV and the
// dialog the press opened. Any other call panics (nil embedded interface).
type fakeActionAPI struct {
	plugin.API
	users   map[string]*model.User
	posts   map[string]*model.Post
	canRead bool
	kv      map[string][]byte
	opened  []model.OpenDialogRequest
}

func (f *fakeActionAPI) GetUser(id string) (*model.User, *model.AppError) {
	if u, ok := f.users[id]; ok {
		return u, nil
	}
	return nil, model.NewAppError("GetUser", "x", nil, "", http.StatusNotFound)
}
func (f *fakeActionAPI) GetPost(id string) (*model.Post, *model.AppError) {
	if p, ok := f.posts[id]; ok {
		return p, nil
	}
	return nil, model.NewAppError("GetPost", "x", nil, "", http.StatusNotFound)
}
func (f *fakeActionAPI) UpdatePost(p *model.Post) (*model.Post, *model.AppError) {
	f.posts[p.Id] = p
	return p, nil
}
func (f *fakeActionAPI) HasPermissionToChannel(string, string, *model.Permission) bool {
	return f.canRead
}
func (f *fakeActionAPI) KVGet(k string) ([]byte, *model.AppError) { return f.kv[k], nil }
func (f *fakeActionAPI) KVSetWithOptions(k string, v []byte, o model.PluginKVSetOptions) (bool, *model.AppError) {
	cur, has := f.kv[k]
	if o.Atomic && (o.OldValue == nil && has || o.OldValue != nil && (!has || string(cur) != string(o.OldValue))) {
		return false, nil
	}
	f.kv[k] = v
	return true, nil
}
func (f *fakeActionAPI) KVDelete(k string) *model.AppError { delete(f.kv, k); return nil }
func (f *fakeActionAPI) OpenInteractiveDialog(d model.OpenDialogRequest) *model.AppError {
	f.opened = append(f.opened, d)
	return nil
}
func (f *fakeActionAPI) LogWarn(string, ...any) {}
func (f *fakeActionAPI) GetPreferenceForUser(string, string, string) (model.Preference, *model.AppError) {
	return model.Preference{}, model.NewAppError("GetPreferenceForUser", "x", nil, "", http.StatusNotFound)
}

const actionPostID = "fecfp88akjgmjkk68y65buk38h"

// actionAPI: the presser alice (a person), the edge bot, the question post with an option button and an "own answer"
// button (props of the prefix "chat"). The returned server answers aiplan's POST /answer and records what it got.
func actionAPI(t *testing.T) (*fakeActionAPI, *[]map[string]any, *[]*http.Request, string) {
	t.Helper()
	var got []map[string]any
	var reqs []*http.Request
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		var v map[string]any
		_ = json.Unmarshal(b, &v)
		got = append(got, v)
		reqs = append(reqs, r)
		w.WriteHeader(200)
		_, _ = w.Write([]byte(`{"state":"answered"}`))
	}))
	t.Cleanup(srv.Close)
	props := model.StringInterface{}
	if err := json.Unmarshal([]byte(`{"chat_ask":{"ref":"hash/Q-3","context":"Which one?","parts":[{"title":"Which one?","text":"pick","options":["a","b"],"explain":["first","second"],"actions":[
		{"id":"p1s1","type":"button","name":"a","integration":{"url":"/plugins/ai-plan/actions/answer","context":{"v":1,"q":"hash/Q-3","part":1,"option":1}}},
		{"id":"p1s2","type":"button","name":"b","integration":{"url":"/plugins/ai-plan/actions/answer","context":{"v":1,"q":"hash/Q-3","part":1,"option":2}}},
		{"id":"p1s3","type":"button","name":"✍️ own answer","integration":{"url":"/plugins/ai-plan/actions/answer","context":{"v":1,"q":"hash/Q-3","part":1,"custom":true}}}]}]},
		"attachments":[{"title":"Which one?","text":"pick","actions":[{"id":"p1s1"},{"id":"p1s2"},{"id":"p1s3"}]}]}`), &props); err != nil {
		t.Fatal(err)
	}
	api := &fakeActionAPI{
		users: map[string]*model.User{
			"u1":  {Id: "u1", Username: "alice"},
			"bot": {Id: "bot", Username: "edge-bot", IsBot: true},
		},
		posts: map[string]*model.Post{actionPostID: {Id: actionPostID, ChannelId: "c1", UserId: "bot",
			Message: "@u1 🗂 for @ops\n❓ Which one?\n_Answered 0 of 1._", Props: props}},
		canRead: true, kv: map[string][]byte{},
	}
	return api, &got, &reqs, srv.URL
}

// okResponse: the handler said yes — HTTP 200, no errors, no ephemeral text.
func okResponse(t *testing.T, w *httptest.ResponseRecorder) {
	t.Helper()
	var v map[string]any
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &v) != nil || v["errors"] != nil || (v["ephemeral_text"] != nil && v["ephemeral_text"] != "") {
		t.Fatalf("response: %d %s", w.Code, w.Body.String())
	}
}

func newActionPlugin(api plugin.API, planURL string) *Plugin {
	p := &Plugin{}
	p.SetAPI(api)
	p.cfg = configuration{PlanURL: planURL, ServiceKey: strings.Repeat("k", 32), AnswerPrefix: "chat"}
	return p
}

func callAnswerAction(p *Plugin, uid, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("POST", "/actions/answer", strings.NewReader(body))
	r.Header.Set("Mattermost-User-Id", uid)
	w := httptest.NewRecorder()
	p.answerAction(w, r)
	return w
}

func TestOwnAnswerButtonOpensTheDialog(t *testing.T) {
	api, got, _, plan := actionAPI(t)
	p := newActionPlugin(api, plan)
	w := callAnswerAction(p, "u1", `{"user_id":"u1","post_id":"`+actionPostID+`","trigger_id":"trig-1","context":{"v":1,"q":"hash/Q-3","part":1,"custom":true}}`)
	okResponse(t, w)
	if len(*got) != 0 {
		t.Fatalf("the dialog press must not call aiplan yet: %v", *got)
	}
	if len(api.opened) != 1 {
		t.Fatalf("dialogs opened: %d", len(api.opened))
	}
	d := api.opened[0]
	if d.TriggerId != "trig-1" || d.URL != "/plugins/ai-plan/answer-dialog" || d.Dialog.CallbackId != "aiplan-answer" || d.Dialog.State == "" ||
		len(d.Dialog.Elements) != 1 || d.Dialog.Elements[0].Name != "answer" || d.Dialog.Elements[0].Type != "textarea" {
		t.Fatalf("dialog: %+v", d)
	}
	if !strings.Contains(d.Dialog.IntroductionText, "pick") {
		t.Fatalf("the dialog does not show the part's text: %q", d.Dialog.IntroductionText)
	}
	var st dialogState
	if err := json.Unmarshal(api.kv[dialogKey(d.Dialog.State)], &st); err != nil || st.Q != "hash/Q-3" || st.Part != 1 || st.Post != actionPostID || st.User != "u1" {
		t.Fatalf("dialog state: %+v %v", st, err)
	}
	// a button that is not on the post is refused and opens nothing
	w = callAnswerAction(p, "u1", `{"user_id":"u1","post_id":"`+actionPostID+`","trigger_id":"trig-2","context":{"v":1,"q":"hash/Q-3","part":2,"custom":true}}`)
	if len(api.opened) != 1 || !strings.Contains(w.Body.String(), "not a question you can answer") {
		t.Fatalf("a foreign button: %d %s", w.Code, w.Body.String())
	}
}

func callAnswerDialog(p *Plugin, uid, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("POST", answerDialogPath, strings.NewReader(body))
	if uid != "" {
		r.Header.Set("Mattermost-User-Id", uid)
	}
	w := httptest.NewRecorder()
	p.answerDialog(w, r)
	return w
}

func TestAnswerDialogWritesTheTextAndDrawsTheCard(t *testing.T) {
	api, got, reqs, plan := actionAPI(t)
	p := newActionPlugin(api, plan)
	state := `{"q":"hash/Q-3","part":1,"post":"` + actionPostID + `","user":"u1"}`
	api.kv[dialogKey("tok1")] = []byte(state)
	w := callAnswerDialog(p, "u1", `{"type":"dialog_submission","callback_id":"aiplan-answer","state":"tok1","user_id":"u1","submission":{"answer":"  своими словами  "}}`)
	okResponse(t, w)
	if len(*got) != 1 {
		t.Fatalf("aiplan calls: %v", *got)
	}
	if body, _ := json.Marshal((*got)[0]); string(body) != `{"parts":[{"n":1,"text":"своими словами"}]}` {
		t.Fatalf("the answer body: %s", body)
	}
	if (*reqs)[0].URL.Path != "/api/plans/hash/questions/Q-3/answer" || (*reqs)[0].Header.Get("x-acting-user-id") != "u1" ||
		(*reqs)[0].Header.Get("x-plan-via") != "chat" || (*reqs)[0].Header.Get("x-service-key") != strings.Repeat("k", 32) {
		t.Fatalf("the plan request: %s %v", (*reqs)[0].URL.Path, (*reqs)[0].Header)
	}
	post := api.posts[actionPostID]
	mark, _ := post.GetProps()["chat_answers"].(map[string]any)["1"].(map[string]any)
	if mark["text"] != "своими словами" || mark["by"] != "alice" || mark["user_id"] != "u1" || mark["done"] != doneID || mark["at"] == nil {
		t.Fatalf("mark: %v", mark)
	}
	if _, has := mark["option"]; has {
		t.Fatal("a text mark carries no option")
	}
	if post.Message != "@u1 🗂 for @ops\n✅ Which one?\nWhich one? → **«своими словами»** — @alice" {
		t.Fatalf("message: %q", post.Message)
	}
	att := post.GetProps()["attachments"].([]any)[0].(map[string]any)
	if att["text"] != "pick\n✅ **«своими словами»** — @alice" || att["actions"] != nil {
		t.Fatalf("attachment: %v", att)
	}
	if _, has := api.kv[dialogKey("tok1")]; has {
		t.Fatal("the dialog state is single-use")
	}
	// the plugin's record names the text: the bridge asks for it before it counts the mark
	if _, has := api.kv[answerRecKey(actionPostID, 1)]; !has {
		t.Fatal("the answer record is missing")
	}
	r := httptest.NewRequest("GET", "/answer?post="+actionPostID+"&part=1", nil)
	r.Header.Set("Mattermost-User-Id", "bot")
	rec := httptest.NewRecorder()
	p.answerCheck(rec, r)
	if s := rec.Body.String(); !strings.Contains(s, `"recorded":true`) || !strings.Contains(s, `"text":"своими словами"`) || strings.Contains(s, `"option"`) {
		t.Fatalf("answer check: %s", s)
	}
}

func TestAnswerDialogRefusals(t *testing.T) {
	api, got, _, plan := actionAPI(t)
	p := newActionPlugin(api, plan)
	state := `{"q":"hash/Q-3","part":1,"post":"` + actionPostID + `","user":"u1"}`
	api.kv[dialogKey("tok1")] = []byte(state)
	call := func(uid, body string) string {
		w := callAnswerDialog(p, uid, body)
		return strings.TrimSpace(w.Body.String())
	}
	if s := call("u1", `{"state":"tok1","user_id":"u1","submission":{"answer":"   "}}`); !strings.Contains(s, `"errors"`) || !strings.Contains(s, "an answer is needed") {
		t.Fatalf("an empty answer: %s", s)
	}
	if s := call("u2", `{"state":"tok1","user_id":"u2","submission":{"answer":"x"}}`); !strings.Contains(s, "expired") {
		t.Fatalf("another person's dialog: %s", s)
	}
	if s := call("u1", `{"state":"nope","user_id":"u1","submission":{"answer":"x"}}`); !strings.Contains(s, "expired") {
		t.Fatalf("an unknown state: %s", s)
	}
	if len(*got) != 0 {
		t.Fatalf("refusals must not reach aiplan: %v", *got)
	}
	if api.posts[actionPostID].GetProps()["chat_answers"] != nil {
		t.Fatal("a refused dialog must not mark the post")
	}
}

func TestOptionPressDrawsTheCardAtOnce(t *testing.T) {
	api, got, _, plan := actionAPI(t)
	p := newActionPlugin(api, plan)
	w := callAnswerAction(p, "u1", `{"user_id":"u1","post_id":"`+actionPostID+`","context":{"v":1,"q":"hash/Q-3","part":1,"option":2}}`)
	okResponse(t, w)
	if len(*got) != 1 {
		t.Fatalf("aiplan calls: %v", *got)
	}
	if body, _ := json.Marshal((*got)[0]); string(body) != `{"parts":[{"n":1,"options":[2]}]}` {
		t.Fatalf("the answer body: %s", body)
	}
	post := api.posts[actionPostID]
	if post.Message != "@u1 🗂 for @ops\n✅ Which one?\nWhich one? → **b** — @alice" {
		t.Fatalf("message: %q", post.Message)
	}
	att := post.GetProps()["attachments"].([]any)[0].(map[string]any)
	if att["text"] != "pick\n✅ **b** — second · @alice" || att["actions"] != nil {
		t.Fatalf("attachment: %v", att)
	}
	mark := post.GetProps()["chat_answers"].(map[string]any)["1"].(map[string]any)
	if anyInt(mark["option"]) != 2 || mark["by"] != "alice" || mark["done"] != doneID {
		t.Fatalf("mark: %v", mark)
	}
}

func TestAnswerDialogStateIsSingleUse(t *testing.T) {
	api, got, _, plan := actionAPI(t)
	state := []byte(`{"q":"hash/Q-3","part":1,"post":"` + actionPostID + `","user":"u1"}`)
	// the dialog was closed without an answer: nothing is written, the state is gone
	api.kv[dialogKey("tok-c")] = state
	w := callAnswerDialog(newActionPlugin(api, plan), "u1", `{"state":"tok-c","user_id":"u1","cancelled":true}`)
	okResponse(t, w)
	if _, has := api.kv[dialogKey("tok-c")]; has || len(*got) != 0 {
		t.Fatal("a cancelled dialog must not write or keep the state")
	}
	// aiplan unreachable at the submission: the state is already used — a second submission does not go through
	api.kv[dialogKey("tok1")] = state
	p := newActionPlugin(api, "http://127.0.0.1:1")
	if w := callAnswerDialog(p, "u1", `{"state":"tok1","user_id":"u1","submission":{"answer":"x"}}`); !strings.Contains(w.Body.String(), "not reachable") {
		t.Fatalf("an unreachable aiplan: %s", w.Body.String())
	}
	if s := callAnswerDialog(p, "u1", `{"state":"tok1","user_id":"u1","submission":{"answer":"x"}}`).Body.String(); !strings.Contains(s, "expired") {
		t.Fatalf("a second submission of the same state: %s", s)
	}
	// no Mattermost session: refused before anything else
	r := httptest.NewRequest("POST", answerDialogPath, strings.NewReader(`{"state":"tok-c","user_id":"u1","submission":{"answer":"x"}}`))
	w2 := httptest.NewRecorder()
	p.answerDialog(w2, r)
	if w2.Code != 401 {
		t.Fatalf("no session: %d", w2.Code)
	}
}
