package knowledge

import (
	"strings"
	"testing"
)

func TestDocRoundTrip(t *testing.T) {
	d := Doc{Name: "seed-db", Description: "How to seed:  the   local DB", Body: "\nRun `make seed`.\n\n"}
	if err := d.Validate(); err != nil {
		t.Fatal(err)
	}
	raw, err := d.Render()
	if err != nil {
		t.Fatal(err)
	}
	got := ParseDoc("seed-db", raw)
	if got.Description != "How to seed: the local DB" || got.Body != "Run `make seed`." {
		t.Fatalf("round trip = %+v", got)
	}
	if plain := ParseDoc("x", []byte("no front matter")); plain.Body != "no front matter" || plain.Description != "" {
		t.Fatalf("plain = %+v", plain)
	}
}

func TestDocValidate(t *testing.T) {
	for name, d := range map[string]Doc{
		"upper name":     {Name: "Seed", Description: "d", Body: "b"},
		"no description": {Name: "seed", Body: "b"},
		"long desc":      {Name: "seed", Description: strings.Repeat("d", MaxDescription+1), Body: "b"},
		"no body":        {Name: "seed", Description: "d", Body: "  "},
		"too large":      {Name: "seed", Description: "d", Body: strings.Repeat("b", MaxDocBytes)},
	} {
		if err := d.Validate(); err == nil {
			t.Errorf("%s: want an error", name)
		}
	}
}

func TestDocNameFromPath(t *testing.T) {
	for path, want := range map[string]string{
		"docs/seed.md": "seed", "rules.md": "", "docs/a/b.md": "", "docs/Seed.md": "", "docs/seed.txt": "",
	} {
		if got := DocName(path); got != want {
			t.Errorf("DocName(%q) = %q, want %q", path, got, want)
		}
	}
}

func TestSlugAndSkillName(t *testing.T) {
	for in, want := range map[string]string{
		"Know App": "know-app", "ACME — Web Portal v2!": "acme-web-portal-v2", "!!!": "repo",
		"a very long project name that goes on": "a-very-long-project",
	} {
		if got := Slug(in); got != want {
			t.Errorf("Slug(%q) = %q, want %q", in, got, want)
		}
	}
	if n := SkillName(Slug(strings.Repeat("x", 80)), strings.Repeat("y", 34)); len(n) > 64 {
		t.Fatalf("skill name %q passes 64 characters", n)
	}
}

func TestCheckRules(t *testing.T) {
	if _, err := CheckRules(strings.Repeat("é", MaxRules)); err != nil {
		t.Fatalf("the cap counts characters, not bytes: %v", err)
	}
	if _, err := CheckRules(strings.Repeat("x", MaxRules+1)); err == nil {
		t.Fatal("rules past the cap passed")
	}
	if _, err := CheckRules("token ghp_" + strings.Repeat("a", 30)); err == nil {
		t.Fatal("a GitHub token passed")
	}
}

func TestBriefSectionCapsLaterProjects(t *testing.T) {
	big := strings.Repeat("r", MaxBriefRules-10)
	out := BriefSection([]Project{
		{Name: "Main", Slug: "main", Rules: big},
		{Name: "Side", Slug: "side", Rules: "side rule that does not fit"},
		{Name: "Empty", Slug: "empty"},
		{Name: "Docs", Slug: "docs", Docs: []Doc{{Name: "seed", Description: "seeding"}}},
	})
	if !strings.Contains(out, big) {
		t.Fatal("the first project's rules must go whole")
	}
	if strings.Contains(out, "side rule") || !strings.Contains(out, "project_rules_get") {
		t.Fatalf("a later project past the cap must be named, not pasted:\n%s", out)
	}
	if strings.Contains(out, "Empty") {
		t.Fatal("a project with no knowledge must not show")
	}
	if !strings.Contains(out, "`project-docs-seed`: seeding (`/workspace/skills/project-docs-seed/prompt.md`)") {
		t.Fatalf("document line missing:\n%s", out)
	}
	if BriefSection([]Project{{Name: "Empty"}}) != "" {
		t.Fatal("no knowledge must write nothing")
	}
}
