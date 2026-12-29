package main

// The answer action: a button on an aiplan question, posted by ai-most (docs/design-mattermost.md, "The button contract").
// Mattermost serves a plugin-relative action URL itself, so the presser arrives as Mattermost-User-Id. The plugin writes the
// answer to aiplan as that person, then merges ai-most's answer mark into the post's props and draws the pressed part as
// answered at once (the bridge then wakes the asking session from the mark and redraws the card on its pass).
// The "own answer" button (context custom) opens an interactive dialog; its submission writes the typed text the same way.

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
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

const (
	pluginID         = "ai-plan"
	answerDialogPath = "/answer-dialog" // the plugin route the "own answer" dialog submits to
	dialogTTL        = 3600             // seconds: the life of a dialog's state (from press to submission)
	answerMaxLen     = 2000             // characters of one's own answer
)

// prefixRe: ai-most's props prefix (names.P), a plain identifier
var prefixRe = regexp.MustCompile(`^[a-z][a-z0-9_]{0,31}$`)

type answerCtx struct {
	Plan   string
	N      string
	Q      string
	Part   int
	Option int
	Custom bool // the "own answer" button: the text comes from the dialog that the press opens
}

// parseAnswer checks the action's context: {"v": 1, "q": "<plan>/Q-<n>", "part": N, "option": M} — or, for the
// "own answer" button, {"v": 1, "q": …, "part": N, "custom": true} without an option.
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
	if !okP || part != float64(int(part)) || part < 1 || part > 50 {
		return a, fmt.Errorf("the button has no part or option")
	}
	a = answerCtx{Plan: m[1], N: m[2], Q: q, Part: int(part)}
	custom, _ := c["custom"].(bool)
	if custom {
		if _, has := c["option"]; has {
			return a, fmt.Errorf("the button has both an option and a custom answer")
		}
		a.Custom = true
		return a, nil
	}
	opt, okO := c["option"].(float64)
	if !okO || opt != float64(int(opt)) || opt < 1 || opt > 50 {
		return a, fmt.Errorf("the button has no part or option")
	}
	a.Option = int(opt)
	return a, nil
}

// answerBody is aiplan's answer by part: one option of one part.
func answerBody(a answerCtx) []byte {
	b, _ := json.Marshal(map[string]any{"parts": []any{map[string]any{"n": a.Part, "options": []int{a.Option}}}})
	return b
}

// answerTextBody is aiplan's answer by part with one's own text (the dialog of the "own answer" button).
func answerTextBody(a answerCtx, text string) []byte {
	b, _ := json.Marshal(map[string]any{"parts": []any{map[string]any{"n": a.Part, "text": text}}})
	return b
}

// mergeMark returns the post's props with ai-most's answer mark for the part merged in; other props and other parts stay.
// An option press marks {option}, one's own text marks {text}; by, user_id, at and done are the same for both.
func mergeMark(props model.StringInterface, prefix string, a answerCtx, text string, u *model.User, at time.Time) model.StringInterface {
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
	m := map[string]any{"by": u.Username, "user_id": u.Id, "at": at.UnixMilli(), "done": doneID}
	if a.Custom {
		m["text"] = text
	} else {
		m["option"] = a.Option
	}
	marks[fmt.Sprint(a.Part)] = m
	out[key] = marks
	return out
}

// hasMark: the part already carries the plugin's mark with this option (or, for one's own text, with this text).
func hasMark(props model.StringInterface, prefix string, a answerCtx, text string) bool {
	marks, _ := props[prefix+"_answers"].(map[string]any)
	m, _ := marks[fmt.Sprint(a.Part)].(map[string]any)
	if m["done"] != doneID {
		return false
	}
	if a.Custom {
		got, _ := m["text"].(string)
		return got == text
	}
	return anyInt(m["option"]) == a.Option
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

// answerUser: the presser as an active person (not a bot, not deleted).
func (p *Plugin) answerUser(uid string) (*model.User, bool) {
	u, appErr := p.API.GetUser(uid)
	return u, appErr == nil && u.DeleteAt == 0 && !u.IsBot
}

// answerPost: the question post of an action: a bot's post, asking this question, carrying this button (a person's post can
// carry any buttons and labels, so it is never trusted), in a channel the presser can read. nil — refuse without a reason:
// one refusal for "no such post", "not yours to see", "not an aiplan button" tells nothing about posts the presser cannot read.
func (p *Plugin) answerPost(uid, postID, prefix string, a answerCtx) *model.Post {
	post, appErr := p.API.GetPost(postID)
	if appErr != nil || !p.API.HasPermissionToChannel(uid, post.ChannelId, model.PermissionReadChannelContent) {
		return nil
	}
	if author, appErr := p.API.GetUser(post.UserId); appErr != nil || !author.IsBot {
		return nil
	}
	props := post.GetProps()
	if askRef(props, prefix) != a.Q || !ownButton(props, prefix, a) {
		return nil
	}
	return post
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
	u, ok := p.answerUser(uid)
	if !ok {
		ephemeral(w, "aiplan: only a person answers")
		return
	}
	c := p.config()
	prefix := c.prefix()
	post := p.answerPost(uid, req.PostId, prefix, a)
	if req.UserId != "" && req.UserId != uid {
		post = nil
	}
	if post == nil {
		ephemeral(w, "aiplan: this is not a question you can answer")
		return
	}
	if a.Custom {
		p.openAnswerDialog(w, req, a, u, prefix, post)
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
	if !fresh && !p.alreadyAnswered(c, u, path, a, "") {
		ephemeral(w, "aiplan refused: "+planError(code, body))
		return
	}
	// the plugin's own record of the answer (plugin KV: no bot can write it); the bridge asks for it before it counts the mark
	if err := p.recordAnswer(req.PostId, a, u.Id, "", fresh); err != nil {
		p.API.LogWarn("ai-plan: recording the answer failed", "post", req.PostId, "err", err.Error())
		ephemeral(w, "aiplan: the answer is recorded, but the check record could not be saved; press again to retry")
		return
	}
	if err := p.markPost(req.PostId, prefix, a, u, ""); err != nil {
		p.API.LogWarn("ai-plan: marking the question post failed", "post", req.PostId, "err", err.Error())
		ephemeral(w, "aiplan: the answer is recorded, but the post could not be marked; press again to retry")
		return
	}
	writeJSON(w, 200, &model.PostActionIntegrationResponse{})
}

// dialogState is what an opened "own answer" dialog remembers under its one-time state token: the question part and the
// post of the card, and the person the dialog was opened for (only they may submit it).
type dialogState struct {
	Q    string `json:"q"`
	Part int    `json:"part"`
	Post string `json:"post"`
	User string `json:"user"`
}

func dialogKey(tok string) string { return "dlg:" + tok }

func dialogToken() (string, error) {
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

// partTextOf: the text of the question part from the ask spec of the post (for the dialog's introduction).
func partTextOf(props model.StringInterface, prefix string, part int) string {
	ask, _ := props[prefix+"_ask"].(map[string]any)
	parts, _ := ask["parts"].([]any)
	if part < 1 || part > len(parts) {
		return ""
	}
	m, _ := parts[part-1].(map[string]any)
	for _, k := range []string{"text", "title"} {
		if t, _ := m[k].(string); strings.TrimSpace(t) != "" {
			return t
		}
	}
	return ""
}

func clipRunes(s string, n int) string {
	rs := []rune(s)
	if len(rs) <= n {
		return s
	}
	return string(rs[:n-1]) + "…"
}

// openAnswerDialog responds to the "own answer" button: it opens the interactive dialog for the part's text. The dialog
// state is a one-time token kept in the plugin KV; the dialog submits to /plugins/<id>/answer-dialog.
func (p *Plugin) openAnswerDialog(w http.ResponseWriter, req model.PostActionIntegrationRequest, a answerCtx, u *model.User, prefix string, post *model.Post) {
	if req.TriggerId == "" {
		ephemeral(w, "aiplan: the answer dialog could not be opened — try again")
		return
	}
	tok, err := dialogToken()
	if err != nil {
		ephemeral(w, "aiplan: the answer dialog could not be opened — try again")
		return
	}
	st, _ := json.Marshal(dialogState{Q: a.Q, Part: a.Part, Post: post.Id, User: u.Id})
	if _, appErr := p.API.KVSetWithOptions(dialogKey(tok), st, model.PluginKVSetOptions{ExpireInSeconds: dialogTTL}); appErr != nil {
		p.API.LogWarn("ai-plan: keeping the dialog state failed", "err", appErr.Error())
		ephemeral(w, "aiplan: the answer dialog could not be opened — try again")
		return
	}
	intro := clipRunes(strings.TrimSpace(partTextOf(post.GetProps(), prefix, a.Part)), 2000)
	if intro != "" {
		intro += "\n\n"
	}
	intro += "Your own answer to " + a.Q + " goes to aiplan as you."
	dialog := model.Dialog{
		CallbackId:       "aiplan-answer",
		Title:            clipRunes("aiplan "+a.Q, model.DialogTitleMaxLength),
		IntroductionText: intro,
		SubmitLabel:      "Answer",
		State:            tok,
		Elements: []model.DialogElement{{
			DisplayName: "Answer", Name: "answer", Type: "textarea", MaxLength: answerMaxLen,
			HelpText: "Your answer to this question",
		}},
	}
	open := model.OpenDialogRequest{TriggerId: req.TriggerId, URL: "/plugins/" + pluginID + answerDialogPath, Dialog: dialog}
	if appErr := p.API.OpenInteractiveDialog(open); appErr != nil {
		p.API.LogWarn("ai-plan: opening the answer dialog failed", "err", appErr.Error())
		_ = p.API.KVDelete(dialogKey(tok))
		ephemeral(w, "aiplan: the answer dialog could not be opened — try again")
		return
	}
	writeJSON(w, 200, &model.PostActionIntegrationResponse{})
}

// answerDialog is the submission of the "own answer" dialog: the typed text is written to aiplan as the person who typed
// it, recorded and marked like an option press, and the card is drawn as answered at once. Errors for the person go back
// in the dialog's "errors" field ({"errors": {"answer": "…"}}), as Mattermost shows them.
func (p *Plugin) answerDialog(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "", http.StatusMethodNotAllowed)
		return
	}
	var req model.SubmitDialogRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req); err != nil {
		http.Error(w, "", http.StatusBadRequest)
		return
	}
	uid := r.Header.Get("Mattermost-User-Id") // only Mattermost itself, for a logged-in submitter (as for the press)
	if uid == "" || (req.UserId != "" && req.UserId != uid) {
		http.Error(w, "", http.StatusUnauthorized)
		return
	}
	formErr := func(text string) { writeJSON(w, 200, map[string]any{"errors": map[string]string{"answer": text}}) }
	const expired = "this dialog has expired — press the button again"
	raw, appErr := p.API.KVGet(dialogKey(req.State))
	var st dialogState
	if appErr != nil || len(raw) == 0 || json.Unmarshal(raw, &st) != nil || st.User != uid || st.Post == "" {
		formErr(expired)
		return
	}
	m := qRef.FindStringSubmatch(st.Q)
	if m == nil || st.Part < 1 {
		formErr(expired)
		return
	}
	if req.Cancelled { // the dialog was closed without an answer: the state is gone, nothing is written
		_ = p.API.KVDelete(dialogKey(req.State))
		writeJSON(w, 200, map[string]any{})
		return
	}
	a := answerCtx{Plan: m[1], N: m[2], Q: st.Q, Part: st.Part, Custom: true}
	u, ok := p.answerUser(uid)
	if !ok {
		formErr("only a person answers")
		return
	}
	c := p.config()
	prefix := c.prefix()
	post := p.answerPost(uid, st.Post, prefix, a)
	if post == nil {
		formErr("this is not a question you can answer")
		return
	}
	text, _ := req.Submission["answer"].(string)
	text = strings.TrimSpace(text)
	if text == "" {
		formErr("an answer is needed")
		return
	}
	if len([]rune(text)) > answerMaxLen {
		formErr(fmt.Sprintf("the answer is too long (up to %d characters)", answerMaxLen))
		return
	}
	// the state is single-use: it is taken atomically before anything is written, so two submissions of one dialog cannot
	// both go through (a second one finds the state used and reads as expired); it stays used until its hour is over
	if ok, appErr := p.API.KVSetWithOptions(dialogKey(req.State), []byte("used"), model.PluginKVSetOptions{Atomic: true, OldValue: raw}); appErr != nil || !ok {
		formErr(expired)
		return
	}
	path := fmt.Sprintf("/api/plans/%s/questions/Q-%s", url.PathEscape(a.Plan), a.N)
	code, body, err := p.planCall(c, u, http.MethodPost, path+"/answer", answerTextBody(a, text))
	if err != nil {
		p.API.LogWarn("ai-plan: aiplan is not reachable", "err", err.Error())
		formErr("aiplan is not reachable now, try again later")
		return
	}
	fresh := code/100 == 2
	if !fresh && !p.alreadyAnswered(c, u, path, a, text) {
		formErr("aiplan refused: " + planError(code, body))
		return
	}
	if err := p.recordAnswer(st.Post, a, u.Id, text, fresh); err != nil {
		p.API.LogWarn("ai-plan: recording the answer failed", "post", st.Post, "err", err.Error())
		formErr("aiplan: the answer is recorded, but the check record could not be saved; press again to retry")
		return
	}
	if err := p.markPost(st.Post, prefix, a, u, text); err != nil {
		p.API.LogWarn("ai-plan: marking the question post failed", "post", st.Post, "err", err.Error())
		formErr("aiplan: the answer is recorded, but the post could not be marked; press again to retry")
		return
	}
	_ = p.API.KVDelete(dialogKey(req.State)) // the used state is cleaned up once the answer is marked
	writeJSON(w, 200, &model.PostActionIntegrationResponse{})
}

// alreadyAnswered: aiplan's question has this option (or, for one's own text, this text) as the whole answer of this part.
func (p *Plugin) alreadyAnswered(c configuration, u *model.User, path string, a answerCtx, text string) bool {
	code, body, err := p.planCall(c, u, http.MethodGet, path, nil)
	if err != nil || code != 200 {
		return false
	}
	var q struct {
		Parts []struct {
			N      int `json:"n"`
			Answer *struct {
				Options []int  `json:"options"`
				Text    string `json:"text"`
			} `json:"answer"`
		} `json:"parts"`
	}
	if json.Unmarshal(body, &q) != nil {
		return false
	}
	for _, pt := range q.Parts {
		if pt.N != a.Part || pt.Answer == nil {
			continue
		}
		if a.Custom {
			return len(pt.Answer.Options) == 0 && pt.Answer.Text == text
		}
		return len(pt.Answer.Options) == 1 && pt.Answer.Options[0] == a.Option
	}
	return false
}

// markPost merges the mark under a per-post lock (plugin KV, atomic): two presses on different parts at once both stay.
// ai-most's own redraw is not under this lock; it merges props too, and the mark it reads is the plugin's. When the mark
// completes the question (every part answered) the card is drawn as answered in the same update (answeredCard): the option or
// the text instead of the buttons, at once, not when the bridge redraws it on its pass (ai-most then wakes the asking session
// from the mark; its own redraw of that card is refused as an edit).
func (p *Plugin) markPost(postID, prefix string, a answerCtx, u *model.User, text string) error {
	key := "lock:" + postID
	got := false
	for i := 0; i < 30 && !got; i++ {
		ok, appErr := p.API.KVSetWithOptions(key, []byte("1"), model.PluginKVSetOptions{Atomic: true, OldValue: nil, ExpireInSeconds: 15})
		if appErr != nil {
			return appErr
		}
		got = ok
		if !got {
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
	props := post.GetProps()
	if hasMark(props, prefix, a, text) {
		return nil // already marked with this choice: a new "at" would wake the asking session again
	}
	props = mergeMark(props, prefix, a, text, u, time.Now())
	if msg, atts, ok := answeredCard(post.Message, props, prefix); ok {
		post.Message = msg
		props["attachments"] = atts
	}
	post.SetProps(props)
	if _, appErr := p.API.UpdatePost(post); appErr != nil {
		return appErr
	}
	return nil
}

// ── the card drawn as answered ──
// ai-most draws an aiplan question card itself (its questions.render): a part is an attachment (title, text, buttons); an
// answered part shows "✅ **answer** — @who" in its text and has no buttons; when every part is answered the text becomes
// "✅ <context>", then one line per part "<title> → **answer** — @who" under the card's head line. The plugin draws the
// same after a press so the card changes at once.

type askPart struct {
	Title   string
	Text    string
	Options []string
	Explain []string
	Actions []any
}

func strList(v any) []string {
	arr, _ := v.([]any)
	out := make([]string, len(arr))
	for i, x := range arr {
		out[i], _ = x.(string)
	}
	return out
}

func askPartOf(m map[string]any) askPart {
	var p askPart
	p.Title, _ = m["title"].(string)
	p.Text, _ = m["text"].(string)
	p.Options = strList(m["options"])
	p.Explain = strList(m["explain"])
	p.Actions, _ = m["actions"].([]any)
	return p
}

// partTitle: the bridge's title of a part — one part, the question alone; several, "Question 2 of 3: …".
func partTitle(p askPart, n, total int) string {
	if total == 1 {
		return p.Title
	}
	return fmt.Sprintf("Question %d of %d: %s", n, total, p.Title)
}

type cardAnswer struct {
	option int
	text   string
	by     string
}

// shown: an option's label, or one's own text in «…».
func (p askPart) shown(a cardAnswer) string {
	if a.option > 0 {
		if a.option <= len(p.Options) {
			return p.Options[a.option-1]
		}
		return fmt.Sprintf("option %d", a.option)
	}
	return "«" + a.text + "»"
}

func (p askPart) meaning(a cardAnswer) string {
	if a.option > 0 && a.option <= len(p.Explain) {
		return p.Explain[a.option-1]
	}
	return ""
}

func anyInt(v any) int {
	switch x := v.(type) {
	case float64:
		return int(x)
	case int:
		return x
	case int64:
		return int(x)
	}
	return 0
}

// cardAnswers: the marks in the props (prefix_answers) that this plugin put there: per part number the option or the text
// and who gave it. A mark without done=pluginID (or without a by) is not an answer the plugin recorded and is not drawn.
func cardAnswers(props model.StringInterface, prefix string) map[int]cardAnswer {
	out := map[int]cardAnswer{}
	marks, _ := props[prefix+"_answers"].(map[string]any)
	for k, v := range marks {
		n, err := strconv.Atoi(k)
		m, _ := v.(map[string]any)
		if err != nil || m == nil || m["done"] != doneID {
			continue
		}
		a := cardAnswer{option: anyInt(m["option"])}
		a.text, _ = m["text"].(string)
		a.by, _ = m["by"].(string)
		if a.by == "" {
			continue
		}
		out[n] = a
	}
	return out
}

// answeredCard: the message and the attachments of the card drawn as fully answered, from the marks in the props.
// ok=false — the post is not one of ai-most's questions (no ask spec), or a part is still unanswered: the card is left as
// it is. Only a card whose every part is answered is redrawn here: the bridge (ai-most) draws a partly answered card itself,
// and a card the plugin edited is no longer "unedited" for the bridge's other operations on it (declining, closing on a
// deadline, asking about it) — none of those concern a question that is fully answered. The first line of the message (who
// is told, which bot asks) stays; everything after it is the bridge's card text.
func answeredCard(message string, props model.StringInterface, prefix string) (string, []any, bool) {
	ask, _ := props[prefix+"_ask"].(map[string]any)
	rawParts, _ := ask["parts"].([]any)
	if ask == nil || len(rawParts) == 0 {
		return "", nil, false
	}
	parts := make([]askPart, len(rawParts))
	for i, x := range rawParts {
		m, _ := x.(map[string]any)
		parts[i] = askPartOf(m)
	}
	ctx, _ := ask["context"].(string)
	ans := cardAnswers(props, prefix)
	out := make([]any, 0, len(parts)+1)
	answered := 0
	for i := range parts {
		p := parts[i]
		att := map[string]any{"title": partTitle(p, i+1, len(parts)), "text": p.Text}
		if x, ok := ans[i+1]; ok && (x.option > 0 || x.text != "") {
			answered++
			line := "✅ **" + p.shown(x) + "**"
			if mean := p.meaning(x); mean != "" {
				line += " — " + mean + " · @" + x.by
			} else {
				line += " — @" + x.by
			}
			if p.Text != "" {
				att["text"] = p.Text + "\n" + line
			} else {
				att["text"] = line
			}
		} else if len(p.Actions) > 0 {
			att["actions"] = p.Actions
		}
		out = append(out, att)
	}
	if answered < len(parts) {
		return "", nil, false // not every part answered yet: the card is left as it is (the bridge draws it on its pass)
	}
	head, body := "", message
	if i := strings.IndexByte(message, '\n'); i >= 0 {
		head, body = message[:i], message[i+1:]
	}
	lines := make([]string, 0, len(parts))
	for i := range parts {
		x := ans[i+1]
		lines = append(lines, fmt.Sprintf("%s → **%s** — @%s", parts[i].Title, parts[i].shown(x), x.by))
	}
	body = "✅ "
	if ctx != "" {
		body += ctx + "\n"
	}
	body += strings.Join(lines, "\n")
	if head != "" {
		return head + "\n" + body, out, true
	}
	return body, out, true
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

// recordAnswer keeps who answered which part of which question with which option (or one's own text); a later press of the
// same part overwrites it. A record of the answer aiplan just took (fresh) replaces the earlier one; a repeat press (aiplan
// already held the answer) only fills a missing record and never changes who is in it.
func (p *Plugin) recordAnswer(postID string, a answerCtx, userID, text string, fresh bool) error {
	rec := map[string]any{"user_id": userID, "q": a.Q}
	if a.Custom {
		rec["text"] = text
	} else {
		rec["option"] = a.Option
	}
	b, _ := json.Marshal(rec)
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
		Text   string `json:"text"`
		Q      string `json:"q"`
	}
	if json.Unmarshal(b, &rec) != nil || rec.UserID == "" {
		no()
		return
	}
	out := map[string]any{"recorded": true, "user_id": rec.UserID, "q": rec.Q}
	if rec.Text != "" {
		out["text"] = rec.Text // one's own text: the bridge shows it as the answer
	} else {
		out["option"] = rec.Option
	}
	writeJSON(w, 200, out)
}
