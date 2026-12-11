package main

// CLI tokens: the aiplan CLI reaches aiplan through this plugin with "Authorization: Bearer <token>", without Mattermost personal
// access tokens. A person gets a token with the /plan token slash command (an ephemeral reply, seen only by them, not stored in a
// post); /plan token revoke ends all of the person's tokens. A token opens aiplan only, never Mattermost.
//
// Token: aiplan-cli.<user id>.<generation>.<expiry unix>.<HMAC>. The HMAC key lives in the plugin's KV store, so tokens survive a
// restart; the generation is per user in KV, and revoking bumps it.
//
// A bot gets its own token with its lead inside: aiplan-bot.<bot id>.<lead id>.<generation>.<expiry unix>.<HMAC>, signed over
// bot.<bot id>.<lead id>.<generation>.<expiry unix> with the same key and the same per-account generation (so /plan token for
// @<bot> and /plan token revoke @<bot> work like the person's, and a person's token never verifies as a bot's and back).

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
	botTTL       = 365 * 24 * time.Hour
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
	_, err := bumpGen(store, uid)
	return err
}

// bumpGen: the atomic bump of the account's generation, returning the generation it set (mintBot signs with exactly that one,
// so two concurrent issues never both end up valid: the loser's generation is already old).
func bumpGen(store kv, uid string) (int64, error) {
	for i := 0; i < 5; i++ {
		old, appErr := store.KVGet(cliGenPrefix + uid)
		if appErr != nil {
			return 0, appErr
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
			return 0, appErr
		}
		if ok {
			return gen + 1, nil
		}
	}
	return 0, fmt.Errorf("revoking raced, try again")
}

func botSign(secret []byte, botID, leadID string, gen, exp int64) string {
	m := hmac.New(sha256.New, secret)
	fmt.Fprintf(m, "bot.%s.%s.%d.%d", botID, leadID, gen, exp)
	return base64.RawURLEncoding.EncodeToString(m.Sum(nil))
}

// mintBot: a token for a bot with its lead, valid botTTL. The bot's generation is bumped first (the same way revokeCLI does),
// so only the newest token — and the lead inside it — is valid; a reissue with another lead moves the lead.
func mintBot(store kv, botID, leadID string, now time.Time) (string, time.Time, error) {
	gen, err := bumpGen(store, botID)
	if err != nil {
		return "", time.Time{}, err
	}
	secret, err := cliSecret(store)
	if err != nil {
		return "", time.Time{}, err
	}
	exp := now.Add(botTTL)
	return fmt.Sprintf("aiplan-bot.%s.%s.%d.%d.%s", botID, leadID, gen, exp.Unix(),
		botSign(secret, botID, leadID, gen, exp.Unix())), exp, nil
}

// verifyBot → the bot id and its lead id of a valid, unexpired, unrevoked bot token, else "", "". A person's CLI token never
// verifies here (another prefix and another signed text) and back.
func verifyBot(store kv, tok string, now time.Time) (string, string) {
	parts := strings.Split(tok, ".")
	if len(parts) != 6 || parts[0] != "aiplan-bot" || !model.IsValidId(parts[1]) || !model.IsValidId(parts[2]) {
		return "", ""
	}
	gen, err1 := strconv.ParseInt(parts[3], 10, 64)
	exp, err2 := strconv.ParseInt(parts[4], 10, 64)
	if err1 != nil || err2 != nil || now.Unix() > exp {
		return "", ""
	}
	secret, err := cliSecret(store)
	if err != nil {
		return "", ""
	}
	if !hmac.Equal([]byte(botSign(secret, parts[1], parts[2], gen, exp)), []byte(parts[5])) {
		return "", ""
	}
	if cur, err := cliGen(store, parts[1]); err != nil || cur != gen {
		return "", ""
	}
	return parts[1], parts[2]
}

// botAPI is the part of the plugin API the bot-token command needs (a fake in tests).
type botAPI interface {
	GetUser(id string) (*model.User, *model.AppError)
	GetUserByUsername(name string) (*model.User, *model.AppError)
	GetBot(botUserID string, includeDeleted bool) (*model.Bot, *model.AppError)
}

// bareName: "@name" or "name" → "name".
func bareName(s string) string {
	return strings.TrimPrefix(strings.TrimSpace(s), "@")
}

// decideBotCmd: what `/plan token for @<bot> [lead @<person>]` (action "issue") and `/plan token revoke @<bot>` (action
// "revoke") may do — the target must be an active bot, the caller a person who is the bot's Mattermost owner (Bot.OwnerId) or
// a plugin admin; the lead is the named person (only a plugin admin may name another than the caller themself), else the
// bot's owner if that is an active person, else the caller; the lead must be an active person. Pure over `dir` and the
// caller's admin flag: tested without a server. Returns the bot and its lead (the lead only when issuing), or a refusal
// reason ("" when allowed).
func decideBotCmd(dir botAPI, action string, caller *model.User, callerAdmin bool, targetName, leadName string) (*model.User, *model.User, string) {
	if caller == nil || caller.IsBot || caller.DeleteAt != 0 {
		return nil, nil, "only a person may act for a bot"
	}
	target := bareName(targetName)
	if target == "" {
		return nil, nil, "name the bot: `/plan token for @<bot>`"
	}
	bot, appErr := dir.GetUserByUsername(target)
	// a deactivated bot may still have its tokens revoked (a leaked token must not come back with the bot); issuing needs an active one
	if appErr != nil || bot == nil || !bot.IsBot || (bot.DeleteAt != 0 && action != "revoke") {
		return nil, nil, fmt.Sprintf("no such active bot: @%s", target)
	}
	ownerID := ""
	if b, appErr := dir.GetBot(bot.Id, false); appErr == nil && b != nil {
		ownerID = b.OwnerId
	}
	if !callerAdmin && ownerID != caller.Id {
		return nil, nil, fmt.Sprintf("only the bot's owner or a plugin admin may act for @%s", target)
	}
	if action == "revoke" {
		return bot, nil, ""
	}
	var lead *model.User
	if ln := bareName(leadName); ln != "" {
		lu, appErr := dir.GetUserByUsername(ln)
		if appErr != nil || lu == nil || lu.DeleteAt != 0 || lu.IsBot {
			return nil, nil, fmt.Sprintf("no such active person as lead: @%s", ln)
		}
		if lu.Id != caller.Id && !callerAdmin {
			return nil, nil, "only a plugin admin may name another lead"
		}
		lead = lu
	} else if ownerID != "" {
		if ou, appErr := dir.GetUser(ownerID); appErr == nil && ou != nil && ou.DeleteAt == 0 && !ou.IsBot {
			lead = ou
		}
	}
	if lead == nil {
		lead = caller
	}
	if lead.DeleteAt != 0 || lead.IsBot {
		return nil, nil, "the lead must be an active person"
	}
	return bot, lead, ""
}

// cliEnvLines: the connection file lines for a token (the slash command and the settings section give the same).
func cliEnvLines(site, tok string) string {
	return fmt.Sprintf("PLAN_URL=%s/plugins/ai-plan/plan\nPLAN_TOKEN=%s\nPLAN_PUBLIC_URL=%s/plan\n", site, tok, site)
}

const slashTrigger = "plan"

func (p *Plugin) registerCommand() error {
	return p.API.RegisterCommand(&model.Command{
		Trigger: slashTrigger, AutoComplete: true, AutoCompleteDesc: "aiplan: questions waiting for you, answer one, a CLI token",
		AutoCompleteHint: "questions | answer <plan>/Q-<n> [<part>] <option> | token | token for @<bot> [lead @<person>] | token revoke | token revoke @<bot>", DisplayName: "aiplan", Description: "aiplan in Mattermost",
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
	if rest, ok := strings.CutPrefix(sub, "token for "); ok {
		return p.botTokenFor(u, rest)
	}
	if rest, ok := strings.CutPrefix(sub, "token revoke "); ok {
		return p.botTokenRevoke(u, rest)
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

const botTokenUsage = "aiplan: usage: `/plan token for @<bot> [lead @<person>]` and `/plan token revoke @<bot>`"

// botTokenFor: `/plan token for @<name> [lead @<person>]` — a token for a bot with its lead. The decision is decideBotCmd;
// issuing bumps the bot's generation, so only the newest token (and its lead) stays valid. The log names bot, lead and issuer,
// never the token.
func (p *Plugin) botTokenFor(caller *model.User, rest string) (*model.CommandResponse, *model.AppError) {
	f := strings.Fields(rest)
	var target, leadName string
	switch len(f) {
	case 1:
		target = f[0]
	case 3:
		if f[1] != "lead" {
			return ephemeralCmd(botTokenUsage), nil
		}
		target, leadName = f[0], f[2]
	default:
		return ephemeralCmd(botTokenUsage), nil
	}
	bot, lead, reason := decideBotCmd(p.API, "issue", caller, p.config().isAdmin(caller), target, leadName)
	if reason != "" {
		return ephemeralCmd("aiplan: " + reason), nil
	}
	tok, exp, err := mintBot(p.API, bot.Id, lead.Id, time.Now())
	if err != nil {
		p.API.LogWarn("ai-plan: minting a bot token failed", "bot", bot.Id, "err", err.Error())
		return ephemeralCmd("aiplan: the token could not be made, try again later"), nil
	}
	p.API.LogInfo("ai-plan: bot token issued", "bot", bot.Id, "bot_name", bot.Username,
		"lead", lead.Id, "lead_name", lead.Username, "by", caller.Id)
	return ephemeralCmd(fmt.Sprintf("aiplan bot token for @%s\nlead: @%s\nvalid until %s — only you see this message, it is not stored.\n"+
		"Put these lines into `~/.config/aiplan/env` (chmod 600) or the environment:\n```\n%s```\n"+
		"It opens aiplan as the bot, never more than its lead. `/plan token revoke @%s` ends the bot's tokens.",
		bot.Username, lead.Username, exp.UTC().Format("2006-01-02"), cliEnvLines(siteURL(p), tok), bot.Username)), nil
}

// botTokenRevoke: `/plan token revoke @<name>` — the bot's owner or a plugin admin ends the bot's tokens (there is no stored
// lead; the generation bump ends every token of the bot).
func (p *Plugin) botTokenRevoke(caller *model.User, rest string) (*model.CommandResponse, *model.AppError) {
	f := strings.Fields(rest)
	if len(f) != 1 {
		return ephemeralCmd(botTokenUsage), nil
	}
	bot, _, reason := decideBotCmd(p.API, "revoke", caller, p.config().isAdmin(caller), f[0], "")
	if reason != "" {
		return ephemeralCmd("aiplan: " + reason), nil
	}
	if err := revokeCLI(p.API, bot.Id); err != nil {
		p.API.LogWarn("ai-plan: revoking a bot's tokens failed", "bot", bot.Id, "err", err.Error())
		return ephemeralCmd("aiplan: revoking failed, try again"), nil
	}
	return ephemeralCmd(fmt.Sprintf("aiplan: all tokens of the bot @%s are revoked. `/plan token for @%s` makes a new one.",
		bot.Username, bot.Username)), nil
}
