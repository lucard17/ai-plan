package main

// The answer action: a button on an aiplan question, posted by ai-most (docs/design-mattermost.md, "The button contract").
// Mattermost serves a plugin-relative action URL itself, so the presser arrives as Mattermost-User-Id. The plugin writes the
// answer to aiplan as that person, then merges ai-most's answer mark into the post's props; ai-most wakes the asking session
// and redraws the post.

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/mattermost/mattermost/server/public/model"
)

// doneID is the value of the answer mark's "done": this plugin's id as the server knows it (ai-most asks the plugin back
// over GET /plugins/<id>/answer before it counts a "done" answer: the mark is a bot-patchable property, the plugin's own record is not)
const doneID = "ai-plan"

// qRef is an aiplan question address: <plan>/Q-<n>
var qRef = regexp.MustCompile(`^([a-z0-9][a-z0-9_.~-]*)/Q-([0-9]{1,9})$`)

// prefixRe: ai-most's props prefix (names.P), a plain identifier
var prefixRe = regexp.MustCompile(`^[a-z][a-z0-9_]{0,31}$`)

type answerCtx struct {
	Plan   string
	N      string
	Q      string
	Part   int
	Option int
}

// parseAnswer checks the action's context: {"v": 1, "q": "<plan>/Q-<n>", "part": N, "option": M}.
func parseAnswer(c map[string]any) (answerCtx, error) {
	var a answerCtx
	if v, _ := c["v"].(float64); v != 1 {
		return a, fmt.Errorf("unknown button version")
	}
	q, _ := c["q"].(string)
	m := qRef.FindStringSubmatch(q)
	if m == nil {
		return a, fmt.Errorf("not an aiplan question: %.60q", q)
	}
	part, okP := c["part"].(float64)
	opt, okO := c["option"].(float64)
	if !okP || !okO || part != float64(int(part)) || opt != float64(int(opt)) || part < 1 || part > 50 || opt < 1 || opt > 50 {
		return a, fmt.Errorf("the button has no part or option")
	}
	return answerCtx{Plan: m[1], N: m[2], Q: q, Part: int(part), Option: int(opt)}, nil
}

// answerBody is aiplan's answer by part: one option of one part.
func answerBody(a answerCtx) []byte {
	b, _ := json.Marshal(map[string]any{"parts": []any{map[string]any{"n": a.Part, "options": []int{a.Option}}}})
	return b
}

// mergeMark returns the post's props with ai-most's answer mark for the part merged in; other props and other parts stay.
func mergeMark(props model.StringInterface, prefix string, a answerCtx, u *model.User, at time.Time) model.StringInterface {
	out := model.StringInterface{}
	for k, v := range props {
		out[k] = v
	}
	key := prefix + "_answers"
	marks := map[string]any{}
	if old, ok := out[key].(map[string]any); ok {
		for k, v := range old {
			marks[k] = v
		}
	}
	marks[fmt.Sprint(a.Part)] = map[string]any{"option": a.Option, "by": u.Username, "user_id": u.Id, "at": at.UnixMilli(), "done": doneID}
	out[key] = marks
	return out
}

// hasMark: the part already carries the plugin's mark with this option.
func hasMark(props model.StringInterface, prefix string, a answerCtx) bool {
	marks, _ := props[prefix+"_answers"].(map[string]any)
	m, _ := marks[fmt.Sprint(a.Part)].(map[string]any)
	opt, _ := m["option"].(float64)
	return m["done"] == doneID && int(opt) == a.Option
}

// askRef: the question the post asks (<prefix>_ask.ref), "" when the post is not an ai-most question.
func askRef(props model.StringInterface, prefix string) string {
	ask, _ := props[prefix+"_ask"].(map[string]any)
	ref, _ := ask["ref"].(string)
	return ref
}

// ownButton: the context {q, part, option} is one of the buttons the post itself carries (<prefix>_ask.parts[part-1].actions),
// so a direct call to the action URL cannot answer with a part or option the post does not offer.
func ownButton(props model.StringInterface, prefix string, a answerCtx) bool {
	ask, _ := props[prefix+"_ask"].(map[string]any)
	parts, _ := ask["parts"].([]any)
	if a.Part > len(parts) {
		return false
	}
	part, _ := parts[a.Part-1].(map[string]any)
	acts, _ := part["actions"].([]any)
	for _, x := range acts {
		act, _ := x.(map[string]any)
		in, _ := act["integration"].(map[string]any)
		c, _ := in["context"].(map[string]any)
		if got, err := parseAnswer(c); err == nil && got == a {
			return true
		}
	}
	return false
}

// planError: aiplan's refusal text ({"error": {"message"}}), else the status.
func planError(code int, body []byte) string {
	var e struct {
		Error struct{ Message string } `json:"error"`
	}
	if json.Unmarshal(body, &e) == nil && e.Error.Message != "" {
		return e.Error.Message
	}
	return fmt.Sprintf("aiplan answered %d", code)
}

func ephemeral(w http.ResponseWriter, text string) {
	writeJSON(w, 200, &model.PostActionIntegrationResponse{EphemeralText: text})
}

func (p *Plugin) answerAction(w http.ResponseWriter, r *http.Request) {
	uid := r.Header.Get("Mattermost-User-Id") // only Mattermost itself, for a logged-in presser
	if uid == "" || r.Method != http.MethodPost {
		http.Error(w, "", http.StatusUnauthorized)
		return
	}
	var req model.PostActionIntegrationRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req); err != nil {
		http.Error(w, "", http.StatusBadRequest)
		return
	}
	a, err := parseAnswer(req.Context)
	if err != nil {
		ephemeral(w, "aiplan: "+err.Error())
		return
	}
	u, appErr := p.API.GetUser(uid)
	if appErr != nil || u.DeleteAt != 0 || u.IsBot {
		ephemeral(w, "aiplan: only a person answers")
		return
	}
	c := p.config()
	prefix := c.prefix()
	post, appErr := p.API.GetPost(req.PostId)
	// one refusal for "no such post", "not yours to see", "not an aiplan button": nothing is told about posts the presser cannot read
	if appErr != nil || (req.UserId != "" && req.UserId != uid) ||
		!p.API.HasPermissionToChannel(uid, post.ChannelId, model.PermissionReadChannelContent) {
		ephemeral(w, "aiplan: this is not a question you can answer")
		return
	}
	// the question post is the bridge's: a bot's post, asking this question, with this button (a person's post can carry
	// any buttons and labels, so it is never trusted)
	if author, appErr := p.API.GetUser(post.UserId); appErr != nil || !author.IsBot ||
		askRef(post.GetProps(), prefix) != a.Q || !ownButton(post.GetProps(), prefix, a) {
		ephemeral(w, "aiplan: this is not a question you can answer")
		return
	}
	path := fmt.Sprintf("/api/plans/%s/questions/Q-%s", url.PathEscape(a.Plan), a.N)
	code, body, err := p.planCall(c, u, http.MethodPost, path+"/answer", answerBody(a))
	if err != nil {
		p.API.LogWarn("ai-plan: aiplan is not reachable", "err", err.Error())
		ephemeral(w, "aiplan is not reachable now, try again later")
		return
	}
	// a refusal while aiplan already holds exactly this answer (a press after a failed mark, a double press): mark anyway,
	// but then this person did not give the answer — the plugin's record is written only if there is none yet (a first press
	// that failed after aiplan took it), never overwritten
	fresh := code/100 == 2
	if !fresh && !p.alreadyAnswered(c, u, path, a) {
		ephemeral(w, "aiplan refused: "+planError(code, body))
		return
	}
	// the plugin's own record of the answer (plugin KV: no bot can write it); the bridge asks for it before it counts the mark
	if err := p.recordAnswer(req.PostId, a, u.Id, fresh); err != nil {
		p.API.LogWarn("ai-plan: recording the answer failed", "post", req.PostId, "err", err.Error())
		ephemeral(w, "aiplan: the answer is recorded, but the check record could not be saved; press again to retry")
		return
	}
	if err := p.markPost(req.PostId, prefix, a, u); err != nil {
		p.API.LogWarn("ai-plan: marking the question post failed", "post", req.PostId, "err", err.Error())
		ephemeral(w, "aiplan: the answer is recorded, but the post could not be marked; press again to retry")
		return
	}
	writeJSON(w, 200, &model.PostActionIntegrationResponse{})
}

// alreadyAnswered: aiplan's question has this option as the whole answer of this part.
func (p *Plugin) alreadyAnswered(c configuration, u *model.User, path string, a answerCtx) bool {
	code, body, err := p.planCall(c, u, http.MethodGet, path, nil)
	if err != nil || code != 200 {
		return false
	}
	var q struct {
		Parts []struct {
			N      int `json:"n"`
			Answer *struct {
				Options []int `json:"options"`
			} `json:"answer"`
		} `json:"parts"`
	}
	if json.Unmarshal(body, &q) != nil {
		return false
	}
	for _, pt := range q.Parts {
		if pt.N == a.Part && pt.Answer != nil && len(pt.Answer.Options) == 1 && pt.Answer.Options[0] == a.Option {
			return true
		}
	}
	return false
}

// markPost merges the mark under a per-post lock (plugin KV, atomic): two presses on different parts at once both stay.
// ai-most's own redraw is not under this lock; it merges props too, and the mark it reads is the plugin's.
func (p *Plugin) markPost(postID, prefix string, a answerCtx, u *model.User) error {
	key := "lock:" + postID
	got := false
	for i := 0; i < 30 && !got; i++ {
		ok, appErr := p.API.KVSetWithOptions(key, []byte("1"), model.PluginKVSetOptions{Atomic: true, OldValue: nil, ExpireInSeconds: 15})
		if appErr != nil {
			return appErr
		}
		if got = ok; !got {
			time.Sleep(100 * time.Millisecond)
		}
	}
	if !got {
		return fmt.Errorf("the post is busy")
	}
	defer func() { _ = p.API.KVDelete(key) }()
	post, appErr := p.API.GetPost(postID)
	if appErr != nil {
		return appErr
	}
	if hasMark(post.GetProps(), prefix, a) {
		return nil // already marked with this option: a new "at" would wake the asking session again
	}
	post.SetProps(mergeMark(post.GetProps(), prefix, a, u, time.Now()))
	if _, appErr := p.API.UpdatePost(post); appErr != nil {
		return appErr
	}
	return nil
}

// planCall: one request to aiplan as the user, with the gateway's headers (the same as the proxy's), via = chat.
func (p *Plugin) planCall(c configuration, u *model.User, method, path string, body []byte) (int, []byte, error) {
	base := strings.TrimSuffix(c.PlanURL, "/")
	if base == "" || len(c.ServiceKey) < 32 {
		return 0, nil, fmt.Errorf("the plan service URL / key is not configured")
	}
	req, err := http.NewRequest(method, base+path, bytes.NewReader(body))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("x-service-key", c.ServiceKey)
	req.Header.Set("x-plan-via", "chat")
	setActing(req.Header, withLocale(p.API, u), c)
	cl := &http.Client{Timeout: 15 * time.Second}
	res, err := cl.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	return res.StatusCode, b, nil
}

// answerRecKey: the plugin's record of one answered part of a post.
func answerRecKey(postID string, part int) string { return fmt.Sprintf("ans:%s:%d", postID, part) }

// recordAnswer keeps who answered which part of which question with which option; a later press of the same part overwrites it.
// A record of the answer aiplan just took (fresh) replaces the earlier one; a repeat press (aiplan already held the answer) only
// fills a missing record and never changes who is in it.
func (p *Plugin) recordAnswer(postID string, a answerCtx, userID string, fresh bool) error {
	b, _ := json.Marshal(map[string]any{"user_id": userID, "option": a.Option, "q": a.Q})
	opts := model.PluginKVSetOptions{}
	if !fresh {
		opts = model.PluginKVSetOptions{Atomic: true, OldValue: nil}
	}
	_, appErr := p.API.KVSetWithOptions(answerRecKey(postID, a.Part), b, opts)
	if appErr != nil {
		return appErr
	}
	return nil
}

var postIDRe = regexp.MustCompile(`^[a-z0-9]{26}$`)

// answerCheck: GET /answer?post=<id>&part=<n> — did this plugin record an answer for the part of the post, and who gave it.
// The caller is a logged-in Mattermost session (the bridge's bot token) that can read the post's channel; for anything else —
// no record, a bad id, a post it cannot read — the same {"recorded": false}.
func (p *Plugin) answerCheck(w http.ResponseWriter, r *http.Request) {
	uid := r.Header.Get("Mattermost-User-Id")
	if uid == "" || r.Method != http.MethodGet {
		http.Error(w, "", http.StatusUnauthorized)
		return
	}
	no := func() { writeJSON(w, 200, map[string]any{"recorded": false}) }
	postID, part := r.URL.Query().Get("post"), 0
	if n, err := strconv.Atoi(r.URL.Query().Get("part")); err == nil {
		part = n
	}
	if !postIDRe.MatchString(postID) || part < 1 || part > 50 {
		no()
		return
	}
	post, appErr := p.API.GetPost(postID)
	if appErr != nil || !p.API.HasPermissionToChannel(uid, post.ChannelId, model.PermissionReadChannelContent) {
		no()
		return
	}
	b, appErr := p.API.KVGet(answerRecKey(postID, part))
	if appErr != nil || len(b) == 0 {
		no()
		return
	}
	var rec struct {
		UserID string `json:"user_id"`
		Option int    `json:"option"`
		Q      string `json:"q"`
	}
	if json.Unmarshal(b, &rec) != nil || rec.UserID == "" {
		no()
		return
	}
	writeJSON(w, 200, map[string]any{"recorded": true, "user_id": rec.UserID, "option": rec.Option, "q": rec.Q})
}
