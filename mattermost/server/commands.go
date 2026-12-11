package main

// /plan questions and /plan answer: aiplan questions waiting for the person, answered by option number, from any client
// (the phone included: slash commands work there, plugin web code does not). Both run as the person, like the page.

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/mattermost/mattermost/server/public/model"
)

const commandHelp = "aiplan:\n" +
	"- `/plan questions` — aiplan questions waiting for your answer\n" +
	"- `/plan answer <plan>/Q-<n> [<part>] <option>` — answer one by option number (part 1 when the question has one part)\n" +
	"- `/plan token` — a CLI token for you and your agents; `/plan token revoke` — end all of them\n" +
	"- `/plan token for @<bot> [lead @<person>]` — a token for a bot with its lead; `/plan token revoke @<bot>` — end the bot's tokens"

const questionsMax = 15

func siteURL(p *Plugin) string {
	if c := p.API.GetConfig(); c != nil && c.ServiceSettings.SiteURL != nil {
		return strings.TrimSuffix(*c.ServiceSettings.SiteURL, "/")
	}
	return ""
}

type qRow struct {
	ID    string `json:"id"`
	Plan  string `json:"plan"`
	N     int    `json:"n"`
	Text  string `json:"text"`
	Parts []struct {
		N       int    `json:"n"`
		Text    string `json:"text"`
		Options []struct {
			Label string `json:"label"`
		} `json:"options"`
		Answer *json.RawMessage `json:"answer"`
	} `json:"parts"`
}

// oneLine: the first non-empty line, cut, without markdown that would break the list.
func oneLine(s string, max int) string {
	for _, l := range strings.Split(s, "\n") {
		if l = strings.TrimSpace(l); l != "" {
			l = strings.NewReplacer("`", "'", "|", "/").Replace(l)
			if r := []rune(l); len(r) > max {
				return string(r[:max-1]) + "…"
			}
			return l
		}
	}
	return ""
}

// questionsMessage renders the open questions to the person (pure: tested without a server).
func questionsMessage(rows []qRow, site string) string {
	if len(rows) == 0 {
		return "aiplan: no questions are waiting for you."
	}
	var b strings.Builder
	fmt.Fprintf(&b, "aiplan: %d question(s) waiting for you", len(rows))
	if len(rows) > questionsMax {
		fmt.Fprintf(&b, " (the oldest %d here)", questionsMax)
		rows = rows[:questionsMax]
	}
	b.WriteString(":\n")
	for _, q := range rows {
		link := fmt.Sprintf("%s/plan/questions?state=open#q-%s-%d", site, url.PathEscape(q.Plan), q.N)
		fmt.Fprintf(&b, "\n**[%s](%s)** %s\n", q.ID, link, oneLine(q.Text, 120))
		for _, pt := range q.Parts {
			if pt.Answer != nil && string(*pt.Answer) != "null" {
				continue
			}
			opts := make([]string, 0, len(pt.Options))
			for i, o := range pt.Options {
				opts = append(opts, fmt.Sprintf("%d) %s", i+1, oneLine(o.Label, 60)))
			}
			head := ""
			if len(q.Parts) > 1 {
				head = fmt.Sprintf("part %d: %s — ", pt.N, oneLine(pt.Text, 80))
			}
			if len(opts) > 0 {
				fmt.Fprintf(&b, "- %s%s\n", head, strings.Join(opts, " · "))
			} else {
				fmt.Fprintf(&b, "- %sa free answer: on the page (the link)\n", head)
			}
		}
	}
	b.WriteString("\nAnswer: `/plan answer <plan>/Q-<n> [<part>] <option>`")
	return b.String()
}

func (p *Plugin) questionsText(u *model.User, site string) string {
	code, body, err := p.planCall(p.config(), u, http.MethodGet, "/api/questions?mine=1", nil)
	if err != nil {
		p.API.LogWarn("ai-plan: /plan questions: aiplan is not reachable", "err", err.Error())
		return "aiplan is not reachable now, try again later"
	}
	if code != 200 {
		return "aiplan refused: " + planError(code, body)
	}
	var v struct {
		Rows []qRow `json:"rows"`
	}
	if json.Unmarshal(body, &v) != nil {
		return "aiplan: an unexpected answer"
	}
	return questionsMessage(v.Rows, site)
}

// parseAnswerArgs: "<plan>/Q-<n> [<part>] <option>" → the answer context.
func parseAnswerArgs(args []string) (answerCtx, error) {
	if len(args) != 2 && len(args) != 3 {
		return answerCtx{}, fmt.Errorf("`/plan answer <plan>/Q-<n> [<part>] <option>`")
	}
	m := qRef.FindStringSubmatch(args[0])
	if m == nil {
		return answerCtx{}, fmt.Errorf("not an aiplan question: %.60q (like hash/Q-3)", args[0])
	}
	nums := args[1:]
	if len(nums) == 1 {
		nums = []string{"1", nums[0]}
	}
	part, e1 := strconv.Atoi(nums[0])
	opt, e2 := strconv.Atoi(nums[1])
	if e1 != nil || e2 != nil || part < 1 || part > 50 || opt < 1 || opt > 50 {
		return answerCtx{}, fmt.Errorf("the part and the option are numbers from 1")
	}
	return answerCtx{Plan: m[1], N: m[2], Q: args[0], Part: part, Option: opt}, nil
}

func (p *Plugin) answerText(u *model.User, args []string) string {
	a, err := parseAnswerArgs(args)
	if err != nil {
		return "aiplan: " + err.Error()
	}
	path := fmt.Sprintf("/api/plans/%s/questions/Q-%s/answer", url.PathEscape(a.Plan), a.N)
	code, body, err := p.planCall(p.config(), u, http.MethodPost, path, answerBody(a))
	if err != nil {
		p.API.LogWarn("ai-plan: /plan answer: aiplan is not reachable", "err", err.Error())
		return "aiplan is not reachable now, try again later"
	}
	if code/100 != 2 {
		return "aiplan refused: " + planError(code, body)
	}
	return fmt.Sprintf("aiplan: %s part %d answered with option %d.", a.Q, a.Part, a.Option)
}
