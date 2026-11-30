package main

// The person's own aiplan settings in Mattermost (Settings → Plugin preferences → aiplan; the web half registers the section).
// Mattermost keeps the radio choices as the person's preferences in the category "pp_ai-plan":
//   - theme: "mattermost" (the page follows the Mattermost theme, the default) or "plan" (aiplan's own dark theme) — the web half
//     reads it, the server does nothing with it;
//   - language: "mattermost" (the person's Mattermost language, the default), "en" or "ru" — the gateway sends it to aiplan as
//     x-acting-user-locale, so the page, the questions in /plan and the answers are in that language.
// The section's CLI token block calls /prefs/cli-token and /prefs/cli-revoke here (a Mattermost session only, POST).

import (
	"net/http"
	"time"

	"github.com/mattermost/mattermost/server/public/model"
)

const (
	prefCategory = "pp_ai-plan" // Mattermost's "pp_" + plugin id
	prefLanguage = "language"
)

// prefs is the part of the plugin API the settings use (a fake in tests).
type prefs interface {
	GetPreferenceForUser(userID, category, name string) (model.Preference, *model.AppError)
}

// localeFor: the language the person chose for aiplan, else their Mattermost language.
func localeFor(store prefs, u *model.User) string {
	if store == nil {
		return u.Locale
	}
	if pr, appErr := store.GetPreferenceForUser(u.Id, prefCategory, prefLanguage); appErr == nil {
		switch pr.Value {
		case "en", "ru":
			return pr.Value
		}
	}
	return u.Locale
}

// withLocale: a copy of the user with the aiplan language in Locale (the user from GetUser is not shared, but a copy keeps it so).
func withLocale(store prefs, u *model.User) *model.User {
	c := *u
	c.Locale = localeFor(store, u)
	return &c
}

// prefsCLI: POST /prefs/cli-token → a new token and the lines to put into the env file; POST /prefs/cli-revoke → all tokens end.
// Only for a Mattermost session (the Mattermost-User-Id header): a CLI token or a page ticket cannot mint or revoke tokens.
func (p *Plugin) prefsCLI(w http.ResponseWriter, r *http.Request) {
	uid := r.Header.Get("Mattermost-User-Id")
	if uid == "" {
		http.Error(w, "", http.StatusUnauthorized)
		return
	}
	if r.Method != http.MethodPost {
		http.Error(w, "", http.StatusMethodNotAllowed)
		return
	}
	u, appErr := p.API.GetUser(uid)
	if appErr != nil || u.IsBot || u.DeleteAt != 0 {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "only a person gets a CLI token"})
		return
	}
	if r.URL.Path == "/prefs/cli-revoke" {
		if err := revokeCLI(p.API, u.Id); err != nil {
			p.API.LogWarn("ai-plan: revoking CLI tokens failed", "err", err.Error())
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "revoking failed, try again"})
			return
		}
		writeJSON(w, 200, map[string]string{"revoked": "all"})
		return
	}
	tok, exp, err := mintCLI(p.API, u.Id, time.Now())
	if err != nil {
		p.API.LogWarn("ai-plan: minting a CLI token failed", "err", err.Error())
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "the token could not be made, try again later"})
		return
	}
	writeJSON(w, 200, map[string]string{"env": cliEnvLines(siteURL(p), tok), "expires": exp.UTC().Format("2006-01-02")})
}
