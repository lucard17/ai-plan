// Package main is the server half of the ai-plan plugin: a trusted gateway in front of aiplan's shared service, and the
// answer action for aiplan question buttons (answer.go).
//
// The browser never talks to plan directly. Every request under /plugins/ai-plan/plan/* is proxied to plan with
// x-service-key (the gateway secret) and x-acting-* (who the Mattermost user is). Identity comes from Mattermost:
// the Mattermost-User-Id header that the Mattermost server sets for authenticated plugin requests. plan's page in an
// iframe sends "Authorization: Bearer <token>" (its shell protocol); the token it gets is a short-lived HMAC ticket minted
// here by /token, so a request that Mattermost did not authenticate (for example because it could not parse that bearer)
// can still be tied to a user — but only by a ticket this plugin signed.
package main

import (
	"bytes"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin"
)

type configuration struct {
	PlanURL      string
	ServiceKey   string
	AnswerPrefix string // ai-most's props prefix (its names.P), default "aimost"
	PlanAdmins   string // Mattermost usernames, comma-separated, that are aiplan admins (besides system admins)

	adminIDs map[string]bool // PlanAdmins resolved to user ids when the configuration is loaded
}

// adminNames: the PlanAdmins usernames, trimmed, without "@", lower case.
func (c configuration) adminNames() []string {
	var out []string
	for _, n := range strings.Split(c.PlanAdmins, ",") {
		if n = strings.ToLower(strings.TrimPrefix(strings.TrimSpace(n), "@")); n != "" {
			out = append(out, n)
		}
	}
	return out
}

// isAdmin: a system admin, or a user whose id PlanAdmins resolved to. By id, not by name: a username a person gave up can be
// taken by someone else, and must not carry the admin role with it.
func (c configuration) isAdmin(u *model.User) bool {
	return u.IsSystemAdmin() || c.adminIDs[u.Id]
}

func (c configuration) prefix() string {
	if prefixRe.MatchString(c.AnswerPrefix) {
		return c.AnswerPrefix
	}
	return "aimost"
}

type Plugin struct {
	plugin.MattermostPlugin
	mu     sync.RWMutex
	cfg    configuration
	secret []byte // signs tickets; per process, so a restart logs pages out (they ask again)
}

const ticketTTL = 10 * time.Minute

func (p *Plugin) OnActivate() error {
	p.secret = make([]byte, 32)
	if _, err := rand.Read(p.secret); err != nil {
		return err
	}
	if _, err := cliSecret(p.API); err != nil {
		return err
	}
	return p.registerCommand()
}

func (p *Plugin) OnConfigurationChange() error {
	var c configuration
	if err := p.API.LoadPluginConfiguration(&c); err != nil {
		return err
	}
	c.adminIDs = map[string]bool{}
	for _, n := range c.adminNames() {
		if u, appErr := p.API.GetUserByUsername(n); appErr == nil && u.DeleteAt == 0 && !u.IsBot {
			c.adminIDs[u.Id] = true
		} else {
			p.API.LogWarn("ai-plan: PlanAdmins: no such active user", "username", n)
		}
	}
	p.mu.Lock()
	p.cfg = c
	p.mu.Unlock()
	return nil
}

func (p *Plugin) config() configuration { p.mu.RLock(); defer p.mu.RUnlock(); return p.cfg }

func (p *Plugin) sign(uid string, exp int64) string {
	m := hmac.New(sha256.New, p.secret)
	fmt.Fprintf(m, "%s.%d", uid, exp)
	return base64.RawURLEncoding.EncodeToString(m.Sum(nil))
}

func (p *Plugin) mint(uid string) string {
	exp := time.Now().Add(ticketTTL).Unix()
	return fmt.Sprintf("aiplan.%s.%d.%s", uid, exp, p.sign(uid, exp))
}

func (p *Plugin) verify(tok string) string {
	parts := strings.Split(tok, ".")
	if len(parts) != 4 || parts[0] != "aiplan" || !model.IsValidId(parts[1]) {
		return ""
	}
	exp, err := strconv.ParseInt(parts[2], 10, 64)
	if err != nil || time.Now().Unix() > exp {
		return ""
	}
	if !hmac.Equal([]byte(p.sign(parts[1], exp)), []byte(parts[3])) {
		return ""
	}
	return parts[1]
}

// who: the Mattermost-authenticated user, else the user of a valid page ticket, bot token or CLI token. Records how, and for
// a bot token also the lead's id (the other ways carry no lead).
func (p *Plugin) who(r *http.Request) (string, string, string) {
	if uid := r.Header.Get("Mattermost-User-Id"); uid != "" {
		return uid, "mattermost", ""
	}
	if b, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer "); ok {
		if uid := p.verify(b); uid != "" {
			return uid, "ticket", ""
		}
		if botID, leadID := verifyBot(p.API, b, time.Now()); botID != "" {
			return botID, "bot", leadID
		}
		if uid := verifyCLI(p.API, b, time.Now()); uid != "" {
			return uid, "cli", ""
		}
	}
	return "", "", ""
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

// rpcSafeWriter: a response writer whose Header() is never nil. Over the plugin RPC the response goes through a stream
// that Mattermost closes when the browser cancels the request; after that the RPC writer's Header() returns nil, and a
// handler (http.Error, http.NotFound, writeJSON, the reverse proxy) calling Header().Set would panic on it and kill the
// whole plugin process. A throwaway map absorbs those writes: the response is simply lost with the client.
type rpcSafeWriter struct{ http.ResponseWriter }

func (w rpcSafeWriter) Header() http.Header {
	if h := w.ResponseWriter.Header(); h != nil {
		return h
	}
	return http.Header{}
}

// Unwrap lets net/http's ResponseController reach Flush on the writer underneath (the reverse proxy flushes through it).
func (w rpcSafeWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (p *Plugin) ServeHTTP(_ *plugin.Context, w http.ResponseWriter, r *http.Request) {
	defer func() {
		if rec := recover(); rec != nil {
			p.API.LogError("ai-plan: request handler panicked", "path", r.URL.Path, "err", fmt.Sprint(rec))
		}
	}()
	p.serveHTTP(rpcSafeWriter{w}, r)
}

func (p *Plugin) serveHTTP(w http.ResponseWriter, r *http.Request) {
	switch {
	case r.URL.Path == "/token":
		uid := r.Header.Get("Mattermost-User-Id") // a ticket is only ever minted for a Mattermost session
		if uid == "" {
			http.Error(w, "", http.StatusUnauthorized)
			return
		}
		writeJSON(w, 200, map[string]string{"token": p.mint(uid)})
	case r.URL.Path == "/whoami":
		uid, how, leadID := p.who(r)
		if uid == "" {
			http.Error(w, "", http.StatusUnauthorized)
			return
		}
		if how == "bot" {
			p.whoamiBot(w, uid, leadID)
			return
		}
		u, appErr := p.API.GetUser(uid)
		if appErr != nil || u.DeleteAt != 0 || u.IsBot {
			http.Error(w, "", http.StatusUnauthorized)
			return
		}
		writeJSON(w, 200, map[string]any{"id": u.Id, "username": u.Username, "email": u.Email, "roles": u.Roles, "via": how,
			"admin": p.config().isAdmin(u), "locale": localeFor(p.API, u)})
	case r.URL.Path == "/prefs/cli-token" || r.URL.Path == "/prefs/cli-revoke":
		p.prefsCLI(w, r)
	case r.URL.Path == "/actions/answer":
		p.answerAction(w, r)
	case r.URL.Path == answerDialogPath:
		p.answerDialog(w, r)
	case r.URL.Path == "/answer":
		p.answerCheck(w, r)
	case r.URL.Path == "/plan" || strings.HasPrefix(r.URL.Path, "/plan/"):
		p.proxy(w, r)
	default:
		http.NotFound(w, r)
	}
}

func (p *Plugin) proxy(w http.ResponseWriter, r *http.Request) {
	c := p.config()
	target, err := url.Parse(c.PlanURL)
	if err != nil || c.PlanURL == "" || len(c.ServiceKey) < 32 {
		http.Error(w, "ai-plan: plan service URL / key not configured", http.StatusServiceUnavailable)
		return
	}
	uid, how, leadID := p.who(r)
	var u, botU, leadU *model.User
	if uid != "" {
		got, appErr := p.API.GetUser(uid)
		switch {
		case how == "bot":
			// a bot token: the bot must be an active bot and its lead an active person, else the request is refused
			if appErr != nil || got.DeleteAt != 0 || !got.IsBot {
				http.Error(w, "", http.StatusUnauthorized)
				return
			}
			lead, lErr := p.API.GetUser(leadID)
			if lErr != nil || lead.DeleteAt != 0 || lead.IsBot {
				http.Error(w, "", http.StatusUnauthorized)
				return
			}
			botU, leadU = got, lead
		case appErr == nil && got.DeleteAt == 0 && !got.IsBot:
			u = withLocale(p.API, got)
		}
	}
	// Over the plugin RPC the request arrives without a usable Content-Length: buffer the (small, capped) body so plan gets it whole.
	body, err := io.ReadAll(io.LimitReader(r.Body, 2<<20))
	if err != nil {
		http.Error(w, "", http.StatusBadRequest)
		return
	}
	r.Body = io.NopCloser(bytes.NewReader(body))
	r.ContentLength = int64(len(body))
	rp := &httputil.ReverseProxy{Rewrite: func(pr *httputil.ProxyRequest) {
		pr.SetURL(target)
		pr.Out.URL.Path = strings.TrimSuffix(target.Path, "/") + strings.TrimPrefix(r.URL.Path, "/plan")
		pr.Out.URL.RawPath = ""
		h := pr.Out.Header
		// the gateway owns these: anything the client sent is dropped
		for k := range h {
			lk := strings.ToLower(k)
			if strings.HasPrefix(lk, "x-acting-") || strings.HasPrefix(lk, "x-bridge-") || lk == "x-service-key" ||
				lk == "authorization" || lk == "cookie" || strings.HasPrefix(lk, "mattermost-") {
				h.Del(k)
			}
		}
		h.Set("x-service-key", c.ServiceKey)
		switch {
		case botU != nil:
			setBotActing(h, botU, leadU)
		case u != nil:
			setActing(h, u, c)
		}
	}}
	rp.ServeHTTP(w, r)
}

// actingName: the name the gateway sends for a user: the full name, else the username.
func actingName(u *model.User) string {
	if n := strings.TrimSpace(u.FirstName + " " + u.LastName); n != "" {
		return n
	}
	return u.Username
}

// setActing: the gateway's identity headers for a Mattermost user (system admin or PlanAdmins → admin).
func setActing(h http.Header, u *model.User, c configuration) {
	h.Set("x-acting-user-id", u.Id)
	h.Set("x-acting-user-name", url.PathEscape(actingName(u)))
	h.Set("x-acting-user-email", u.Email)
	if u.Locale != "" {
		h.Set("x-acting-user-locale", u.Locale)
	}
	roles := []string{}
	if c.isAdmin(u) {
		roles = append(roles, "admin")
	}
	h.Set("x-acting-roles", strings.Join(roles, ","))
}

// setBotActing: the gateway's identity headers for a bot acting as itself. The roles are exactly "bot" — never "admin", even
// if the bot is in PlanAdmins — plus the lead's id, name and email; the lead's admin is not passed on. The caller checks the
// bot and the lead are active before this.
func setBotActing(h http.Header, bot, lead *model.User) {
	h.Set("x-acting-user-id", bot.Id)
	h.Set("x-acting-user-name", url.PathEscape(actingName(bot)))
	h.Set("x-acting-user-email", bot.Email)
	if bot.Locale != "" {
		h.Set("x-acting-user-locale", bot.Locale)
	}
	h.Set("x-acting-roles", "bot")
	h.Set("x-acting-lead-id", lead.Id)
	h.Set("x-acting-lead-name", url.PathEscape(actingName(lead)))
	h.Set("x-acting-lead-email", lead.Email)
}

// whoamiBot: /whoami for a bot token — the bot and its lead must both be active (the lead a person), else 401 like any other
// refused way. The answer names the bot and its lead; a bot is never an admin of aiplan.
func (p *Plugin) whoamiBot(w http.ResponseWriter, botID, leadID string) {
	bot, appErr := p.API.GetUser(botID)
	if appErr != nil || bot.DeleteAt != 0 || !bot.IsBot {
		http.Error(w, "", http.StatusUnauthorized)
		return
	}
	lead, appErr := p.API.GetUser(leadID)
	if appErr != nil || lead.DeleteAt != 0 || lead.IsBot {
		http.Error(w, "", http.StatusUnauthorized)
		return
	}
	writeJSON(w, 200, map[string]any{"id": bot.Id, "username": bot.Username, "bot": true,
		"lead": map[string]any{"id": lead.Id, "username": lead.Username}, "via": "bot", "admin": false})
}

// UserHasBeenDeactivated ends the person's CLI tokens: a reactivated account does not bring old tokens back. A deactivated
// person who leads bots needs nothing here: the lead is read per request (the gateway refuses a bot whose lead is not active).
func (p *Plugin) UserHasBeenDeactivated(_ *plugin.Context, u *model.User) {
	if err := revokeCLI(p.API, u.Id); err != nil {
		p.API.LogWarn("ai-plan: revoking CLI tokens of a deactivated user failed", "user", u.Id, "err", err.Error())
	}
}

func main() { plugin.ClientMain(&Plugin{}) }
