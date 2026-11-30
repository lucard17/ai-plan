package main

// CLI tokens: the aiplan CLI reaches aiplan through this plugin with "Authorization: Bearer <token>", without Mattermost personal
// access tokens. A person gets a token with the /plan token slash command (an ephemeral reply, seen only by them, not stored in a
// post); /plan token revoke ends all of the person's tokens. A token opens aiplan only, never Mattermost.
//
// Token: aiplan-cli.<user id>.<generation>.<expiry unix>.<HMAC>. The HMAC key lives in the plugin's KV store, so tokens survive a
// restart; the generation is per user in KV, and revoking bumps it.

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/plugin"
)

const (
	cliTTL       = 90 * 24 * time.Hour
	cliSecretKey = "cli-secret"
	cliGenPrefix = "cli-gen:"
)

// kv is the part of the plugin API the tokens use (a fake in tests).
type kv interface {
	KVGet(key string) ([]byte, *model.AppError)
	KVSetWithOptions(key string, value []byte, options model.PluginKVSetOptions) (bool, *model.AppError)
}

// cliSecret: the HMAC key, created once (atomic: two servers of a cluster end up with the same key), then kept in memory per
// store (it never changes; to end every token at once, delete the KV key "cli-secret" and restart the plugin).
var secretCache sync.Map // kv → []byte

func cliSecret(store kv) ([]byte, error) {
	if b, ok := secretCache.Load(store); ok {
		return b.([]byte), nil
	}
	b, err := loadSecret(store)
	if err == nil {
		secretCache.Store(store, b)
	}
	return b, err
}

func loadSecret(store kv) ([]byte, error) {
	if b, appErr := store.KVGet(cliSecretKey); appErr != nil {
		return nil, appErr
	} else if len(b) == 32 {
		return b, nil
	} else if len(b) != 0 {
		return nil, fmt.Errorf("the CLI token key in KV is damaged (%d bytes): delete the KV key %q and restart", len(b), cliSecretKey)
	}
	fresh := make([]byte, 32)
	if _, err := rand.Read(fresh); err != nil {
		return nil, err
	}
	if _, appErr := store.KVSetWithOptions(cliSecretKey, fresh, model.PluginKVSetOptions{Atomic: true, OldValue: nil}); appErr != nil {
		return nil, appErr
	}
	b, appErr := store.KVGet(cliSecretKey)
	if appErr != nil || len(b) != 32 {
		return nil, fmt.Errorf("the CLI token key is not readable")
	}
	return b, nil
}

func cliGen(store kv, uid string) (int64, error) {
	b, appErr := store.KVGet(cliGenPrefix + uid)
	if appErr != nil {
		return 0, appErr
	}
	if len(b) == 0 {
		return 0, nil
	}
	return strconv.ParseInt(string(b), 10, 64)
}

func cliSign(secret []byte, uid string, gen, exp int64) string {
	m := hmac.New(sha256.New, secret)
	fmt.Fprintf(m, "cli.%s.%d.%d", uid, gen, exp)
	return base64.RawURLEncoding.EncodeToString(m.Sum(nil))
}

func mintCLI(store kv, uid string, now time.Time) (string, time.Time, error) {
	secret, err := cliSecret(store)
	if err != nil {
		return "", time.Time{}, err
	}
	gen, err := cliGen(store, uid)
	if err != nil {
		return "", time.Time{}, err
	}
	exp := now.Add(cliTTL)
	return fmt.Sprintf("aiplan-cli.%s.%d.%d.%s", uid, gen, exp.Unix(), cliSign(secret, uid, gen, exp.Unix())), exp, nil
}

// verifyCLI → the user id of a valid, unexpired, unrevoked token, else "".
func verifyCLI(store kv, tok string, now time.Time) string {
	parts := strings.Split(tok, ".")
	if len(parts) != 5 || parts[0] != "aiplan-cli" || !model.IsValidId(parts[1]) {
		return ""
	}
	gen, err1 := strconv.ParseInt(parts[2], 10, 64)
	exp, err2 := strconv.ParseInt(parts[3], 10, 64)
	if err1 != nil || err2 != nil || now.Unix() > exp {
		return ""
	}
	secret, err := cliSecret(store)
	if err != nil {
		return ""
	}
	if !hmac.Equal([]byte(cliSign(secret, parts[1], gen, exp)), []byte(parts[4])) {
		return ""
	}
	if cur, err := cliGen(store, parts[1]); err != nil || cur != gen {
		return ""
	}
	return parts[1]
}

// revokeCLI bumps the user's generation: every token issued before stops working.
func revokeCLI(store kv, uid string) error {
	for i := 0; i < 5; i++ {
		old, appErr := store.KVGet(cliGenPrefix + uid)
		if appErr != nil {
			return appErr
		}
		gen := int64(0)
		if len(old) > 0 {
			if g, err := strconv.ParseInt(string(old), 10, 64); err == nil {
				gen = g
			}
		}
		var oldVal []byte
		if len(old) > 0 {
			oldVal = old
		}
		ok, appErr := store.KVSetWithOptions(cliGenPrefix+uid, []byte(strconv.FormatInt(gen+1, 10)), model.PluginKVSetOptions{Atomic: true, OldValue: oldVal})
		if appErr != nil {
			return appErr
		}
		if ok {
			return nil
		}
	}
	return fmt.Errorf("revoking raced, try again")
}

// cliEnvLines: the connection file lines for a token (the slash command and the settings section give the same).
func cliEnvLines(site, tok string) string {
	return fmt.Sprintf("PLAN_URL=%s/plugins/ai-plan/plan\nPLAN_TOKEN=%s\nPLAN_PUBLIC_URL=%s/plan\n", site, tok, site)
}

const slashTrigger = "plan"

func (p *Plugin) registerCommand() error {
	return p.API.RegisterCommand(&model.Command{
		Trigger: slashTrigger, AutoComplete: true, AutoCompleteDesc: "aiplan: questions waiting for you, answer one, a CLI token",
		AutoCompleteHint: "questions | answer <plan>/Q-<n> [<part>] <option> | token | token revoke", DisplayName: "aiplan", Description: "aiplan in Mattermost",
	})
}

func ephemeralCmd(text string) *model.CommandResponse {
	return &model.CommandResponse{ResponseType: model.CommandResponseTypeEphemeral, Text: text}
}

func (p *Plugin) ExecuteCommand(_ *plugin.Context, args *model.CommandArgs) (*model.CommandResponse, *model.AppError) {
	f := strings.Fields(args.Command)
	sub := strings.Join(f[1:], " ")
	u, appErr := p.API.GetUser(args.UserId)
	if appErr != nil || u.IsBot || u.DeleteAt != 0 {
		return ephemeralCmd("aiplan: only a person gets a CLI token"), nil
	}
	switch sub {
	case "token":
		tok, exp, err := mintCLI(p.API, u.Id, time.Now())
		if err != nil {
			p.API.LogWarn("ai-plan: minting a CLI token failed", "err", err.Error())
			return ephemeralCmd("aiplan: the token could not be made, try again later"), nil
		}
		site := siteURL(p)
		return ephemeralCmd(fmt.Sprintf("Your aiplan CLI token (valid until %s; only you see this message, it is not stored). "+
			"Put these lines into `~/.config/aiplan/env` (chmod 600) or the environment:\n```\n%s```\n"+
			"It opens aiplan as you (and your agents), not Mattermost. `/plan token revoke` ends all your tokens.",
			exp.UTC().Format("2006-01-02"), cliEnvLines(site, tok))), nil
	case "token revoke":
		if err := revokeCLI(p.API, u.Id); err != nil {
			p.API.LogWarn("ai-plan: revoking CLI tokens failed", "err", err.Error())
			return ephemeralCmd("aiplan: revoking failed, try again"), nil
		}
		return ephemeralCmd("aiplan: all your CLI tokens are revoked. `/plan token` makes a new one."), nil
	case "questions", "q":
		return ephemeralCmd(p.questionsText(u, siteURL(p))), nil
	default:
		if strings.HasPrefix(sub, "answer ") || strings.HasPrefix(sub, "a ") {
			return ephemeralCmd(p.answerText(u, f[2:])), nil
		}
		return ephemeralCmd(commandHelp), nil
	}
}
