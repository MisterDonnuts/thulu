package knowledge

import (
	"fmt"
	"strings"
	"unicode/utf8"

	"gopkg.in/yaml.v3"

	"github.com/MisterDonnuts/thulu/internal/i18n"
)

type Project struct {
	Name  string
	Slug  string
	Rules string
	Docs  []Doc
}

func (p *Project) empty() bool { return strings.TrimSpace(p.Rules) == "" && len(p.Docs) == 0 }

const SkillsDir = "/workspace/skills/"

func BriefSection(projects []Project) string {
	var b strings.Builder
	budget := MaxBriefRules
	wrote := false
	for i := range projects {
		p := &projects[i]
		if p.empty() {
			continue
		}
		if !wrote {
			b.WriteString(i18n.Text("knowledge.prompts.heading"))
			wrote = true
		}
		writeRules(&b, p, i == 0, &budget)
		writeDocs(&b, p)
	}
	return b.String()
}

func writeRules(b *strings.Builder, p *Project, first bool, budget *int) {
	rules := strings.TrimSpace(p.Rules)
	if rules == "" {
		return
	}
	size := utf8.RuneCountInString(rules)
	if !first && size > *budget {
		b.WriteString(i18n.Text("knowledge.prompts.rules_omitted", "project", p.Name))
		return
	}
	*budget -= size
	b.WriteString(i18n.Text("knowledge.prompts.rules_heading", "project", p.Name))
	b.WriteString(rules)
	b.WriteString("\n\n")
}

func writeDocs(b *strings.Builder, p *Project) {
	if len(p.Docs) == 0 {
		return
	}
	b.WriteString(i18n.Text("knowledge.prompts.docs_heading", "project", p.Name))
	for i := range p.Docs {
		name := SkillName(p.Slug, p.Docs[i].Name)
		fmt.Fprintf(b, "- `%s`: %s (`%s%s/prompt.md`)\n", name, p.Docs[i].Description, SkillsDir, name) //i18n:ignore list markup
	}
	b.WriteString("\n")
}

type skillMeta struct {
	Name        string `yaml:"name"`
	Description string `yaml:"description"`
	Enforcement string `yaml:"enforcement"`
}

func SkillFiles(projectSlug string, d *Doc) (name string, meta, prompt []byte, err error) {
	name = SkillName(projectSlug, d.Name)
	meta, err = SkillMeta(name, d.Description)
	return name, meta, []byte(d.Body + "\n"), err
}

func SkillMeta(name, description string) ([]byte, error) {
	return yaml.Marshal(skillMeta{Name: name, Description: description, Enforcement: "on_demand"})
}

func SkillDescription(meta []byte) (string, error) {
	var m skillMeta
	err := yaml.Unmarshal(meta, &m)
	return m.Description, err
}

func AgentsMD(projectName, rules string, docs []Doc) string {
	var b strings.Builder
	fmt.Fprintf(&b, "# %s\n\n", projectName)
	if r := strings.TrimSpace(rules); r != "" {
		fmt.Fprintf(&b, "## Rules\n\n%s\n\n", r) //i18n:ignore AGENTS.md heading, read by agents
	}
	for i := range docs {
		d := &docs[i]
		fmt.Fprintf(&b, "## %s\n\n%s\n\n%s\n\n", d.Name, d.Description, strings.TrimSpace(d.Body))
	}
	return strings.TrimRight(b.String(), "\n") + "\n"
}
