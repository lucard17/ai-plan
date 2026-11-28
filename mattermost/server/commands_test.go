package main

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestParseAnswerArgs(t *testing.T) {
	a, err := parseAnswerArgs([]string{"hash/Q-3", "2"})
	if err != nil || a.Plan != "hash" || a.N != "3" || a.Part != 1 || a.Option != 2 {
		t.Fatal(a, err)
	}
	a, err = parseAnswerArgs([]string{"hash/Q-3", "2", "1"})
	if err != nil || a.Part != 2 || a.Option != 1 {
		t.Fatal(a, err)
	}
	for _, bad := range [][]string{{}, {"hash/Q-3"}, {"Q-3", "1"}, {"../x/Q-3", "1"}, {"hash/Q-3", "0"}, {"hash/Q-3", "x"}, {"hash/Q-3", "1", "2", "3"}} {
		if _, err := parseAnswerArgs(bad); err == nil {
			t.Errorf("accepted %v", bad)
		}
	}
}

func TestQuestionsMessage(t *testing.T) {
	if !strings.Contains(questionsMessage(nil, "https://c"), "no questions") {
		t.Fatal("empty")
	}
	var rows []qRow
	_ = json.Unmarshal([]byte(`[
	 {"id":"hash/Q-3","plan":"hash","n":3,"text":"Storage\nmore lines","parts":[
	   {"n":1,"text":"Which base?","options":[{"label":"Postgres"},{"label":"SQLite"}],"answer":{"options":[1]}},
	   {"n":2,"text":"When?","options":[{"label":"now"},{"label":"la`+"`"+`ter"}],"answer":null}]},
	 {"id":"x/Q-1","plan":"x","n":1,"text":"Free?","parts":[{"n":1,"text":"Free?","options":[]}]}]`), &rows)
	m := questionsMessage(rows, "https://c")
	for _, want := range []string{"2 question(s)", "**[hash/Q-3](https://c/plan/questions?state=open#q-hash-3)** Storage", "part 2: When? — 1) now · 2) la'ter", "a free answer", "/plan answer"} {
		if !strings.Contains(m, want) {
			t.Errorf("no %q in\n%s", want, m)
		}
	}
	if strings.Contains(m, "Which base?") || strings.Contains(m, "more lines") {
		t.Error("an answered part or the rest of the text is shown")
	}
}
