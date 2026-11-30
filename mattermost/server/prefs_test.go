package main

import (
	"testing"

	"github.com/mattermost/mattermost/server/public/model"
)

type fakePrefs map[string]string // "<user>/<category>/<name>" → value

func (f fakePrefs) GetPreferenceForUser(uid, cat, name string) (model.Preference, *model.AppError) {
	if v, ok := f[uid+"/"+cat+"/"+name]; ok {
		return model.Preference{UserId: uid, Category: cat, Name: name, Value: v}, nil
	}
	return model.Preference{}, model.NewAppError("GetPreferenceForUser", "not found", nil, "", 404)
}

func TestLocaleForTheChosenLanguageElseMattermosts(t *testing.T) {
	u := &model.User{Id: "u1", Locale: "ru"}
	for _, c := range []struct {
		pref, want string
	}{{"", "ru"}, {"mattermost", "ru"}, {"en", "en"}, {"ru", "ru"}, {"de", "ru"}} {
		f := fakePrefs{}
		if c.pref != "" {
			f["u1/pp_ai-plan/language"] = c.pref
		}
		if got := localeFor(f, u); got != c.want {
			t.Fatalf("pref %q: want %q got %q", c.pref, c.want, got)
		}
	}
	if localeFor(nil, u) != "ru" {
		t.Fatal("no store: the Mattermost language")
	}
	f := fakePrefs{"u1/pp_ai-plan/language": "en"}
	if v := withLocale(f, u); v.Locale != "en" || u.Locale != "ru" || v.Id != "u1" {
		t.Fatal("withLocale must copy, not change the user", v.Locale, u.Locale)
	}
	if localeFor(fakePrefs{"u2/pp_ai-plan/language": "en"}, u) != "ru" {
		t.Fatal("another user's choice must not apply")
	}
}

func TestCLIEnvLines(t *testing.T) {
	want := "PLAN_URL=https://chat.example.test/plugins/ai-plan/plan\nPLAN_TOKEN=T\nPLAN_PUBLIC_URL=https://chat.example.test/plan\n"
	if got := cliEnvLines("https://chat.example.test", "T"); got != want {
		t.Fatalf("%q", got)
	}
}
