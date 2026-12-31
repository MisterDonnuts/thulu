package knowledge

import (
	"bytes"
	"context"
	"errors"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"gopkg.in/yaml.v3"

	"github.com/MisterDonnuts/thulu/internal/agentstore"
	"github.com/MisterDonnuts/thulu/internal/apperr"
)

const (
	Kind      = agentstore.KindProject
	RulesPath = "rules.md"
	docsDir   = "docs/"
	docExt    = ".md"

	MaxRules       = 4000
	MaxBriefRules  = 12000
	MaxDocBytes    = 64 << 10
	MaxDescription = 300
	MaxDocs        = 100
	SkillPrefix    = "project-"
)

var (
	ErrRulesTooLong       error = apperr.Invalid("knowledge.errors.rules_too_long", "max", MaxRules)
	ErrDocTooLarge        error = apperr.TooLarge("knowledge.errors.doc_too_large", "max", MaxDocBytes)
	ErrDocName            error = apperr.Invalid("knowledge.errors.doc_name")
	ErrDocDescription     error = apperr.Invalid("knowledge.errors.doc_description", "max", MaxDescription)
	ErrDocBody            error = apperr.Invalid("knowledge.errors.doc_body")
	ErrTooManyDocs        error = apperr.Invalid("knowledge.errors.too_many_docs", "max", MaxDocs)
	ErrDocNotFound        error = apperr.NotFound("knowledge.errors.doc_not_found")
	ErrRevisionNotProject error = apperr.NotFound("knowledge.errors.revision_not_found")
)

var docNameRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,33}$`)

func ValidDocName(name string) error {
	if !docNameRe.MatchString(name) {
		return ErrDocName
	}
	return nil
}

func DocPath(name string) string { return docsDir + name + docExt }

func DocName(path string) string {
	if !strings.HasPrefix(path, docsDir) || !strings.HasSuffix(path, docExt) {
		return ""
	}
	name := strings.TrimSuffix(strings.TrimPrefix(path, docsDir), docExt)
	if ValidDocName(name) != nil {
		return ""
	}
	return name
}

type Doc struct {
	Name        string    `json:"name"`
	Description string    `json:"description"`
	Body        string    `json:"body"`
	UpdatedAt   time.Time `json:"updated_at,omitzero"`
	UpdatedBy   string    `json:"updated_by,omitempty"`
}

type frontmatter struct {
	Description string `yaml:"description"`
}

var fence = []byte("---\n")

func (d *Doc) Validate() error {
	if err := ValidDocName(d.Name); err != nil {
		return err
	}
	d.Description = strings.Join(strings.Fields(d.Description), " ")
	if d.Description == "" || utf8.RuneCountInString(d.Description) > MaxDescription {
		return ErrDocDescription
	}
	d.Body = strings.TrimSpace(d.Body)
	if d.Body == "" {
		return ErrDocBody
	}
	raw, err := d.Render()
	if err != nil {
		return err
	}
	if len(raw) > MaxDocBytes {
		return ErrDocTooLarge
	}
	return nil
}

func (d *Doc) Render() ([]byte, error) {
	meta, err := yaml.Marshal(frontmatter{Description: d.Description})
	if err != nil {
		return nil, err
	}
	var b bytes.Buffer
	b.Write(fence)
	b.Write(meta)
	b.Write(fence)
	b.WriteString("\n")
	b.WriteString(d.Body)
	b.WriteString("\n")
	return b.Bytes(), nil
}

func ParseDoc(name string, raw []byte) Doc {
	d := Doc{Name: name}
	rest, ok := bytes.CutPrefix(raw, fence)
	if !ok {
		d.Body = strings.TrimSpace(string(raw))
		return d
	}
	meta, body, ok := bytes.Cut(rest, append([]byte("\n"), fence...))
	if !ok {
		d.Body = strings.TrimSpace(string(raw))
		return d
	}
	var fm frontmatter
	if yaml.Unmarshal(meta, &fm) == nil {
		d.Description = fm.Description
	}
	d.Body = strings.TrimSpace(string(body))
	return d
}

func CheckRules(text string) (string, error) {
	text = strings.TrimSpace(text)
	if utf8.RuneCountInString(text) > MaxRules {
		return "", ErrRulesTooLong
	}
	if err := agentstore.ScanForSecrets([]byte(text)); err != nil {
		return "", err
	}
	return text, nil
}

var slugRe = regexp.MustCompile(`[^a-z0-9]+`)

func Slug(projectName string) string {
	s := strings.Trim(slugRe.ReplaceAllString(strings.ToLower(projectName), "-"), "-")
	if len(s) > 20 {
		s = strings.TrimRight(s[:20], "-")
	}
	if s == "" {
		s = "repo"
	}
	return s
}

func SkillName(projectSlug, doc string) string {
	return SkillPrefix + projectSlug + "-" + doc
}

type Store struct {
	files *agentstore.Store
}

func New(files *agentstore.Store) *Store { return &Store{files: files} }

func (s *Store) Rules(ctx context.Context, ws, projectID string) (agentstore.File, error) {
	f, err := s.files.ReadFile(ctx, ws, Kind, projectID, RulesPath)
	if errors.Is(err, agentstore.ErrNotFound) {
		return agentstore.File{Kind: Kind, Owner: projectID, Path: RulesPath}, nil
	}
	return f, err
}

func (s *Store) PutRules(ctx context.Context, ws, projectID, text, actor string) (agentstore.File, error) {
	clean, err := CheckRules(text)
	if err != nil {
		return agentstore.File{}, err
	}
	if clean == "" {
		err := s.files.DeleteFile(ctx, ws, Kind, projectID, RulesPath, actor)
		if err != nil && !errors.Is(err, agentstore.ErrNotFound) {
			return agentstore.File{}, err
		}
		return agentstore.File{Kind: Kind, Owner: projectID, Path: RulesPath}, nil
	}
	return s.files.PutFile(ctx, ws, Kind, projectID, RulesPath, []byte(clean+"\n"), actor)
}

func (s *Store) Docs(ctx context.Context, ws, projectID string) ([]Doc, error) {
	files, err := s.files.ReadOwner(ctx, ws, Kind, projectID)
	if err != nil {
		return nil, err
	}
	out := []Doc{}
	for i := range files {
		name := DocName(files[i].Path)
		if name == "" {
			continue
		}
		d := ParseDoc(name, files[i].Body)
		d.UpdatedAt, d.UpdatedBy = files[i].UpdatedAt, files[i].UpdatedBy
		out = append(out, d)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

func (s *Store) Doc(ctx context.Context, ws, projectID, name string) (Doc, error) {
	if err := ValidDocName(name); err != nil {
		return Doc{}, err
	}
	f, err := s.files.ReadFile(ctx, ws, Kind, projectID, DocPath(name))
	if errors.Is(err, agentstore.ErrNotFound) {
		return Doc{}, ErrDocNotFound
	}
	if err != nil {
		return Doc{}, err
	}
	d := ParseDoc(name, f.Body)
	d.UpdatedAt, d.UpdatedBy = f.UpdatedAt, f.UpdatedBy
	return d, nil
}

func (s *Store) PutDoc(ctx context.Context, ws, projectID string, d Doc, actor string) (Doc, error) {
	if err := d.Validate(); err != nil {
		return Doc{}, err
	}
	if _, err := s.Doc(ctx, ws, projectID, d.Name); errors.Is(err, ErrDocNotFound) {
		docs, listErr := s.Docs(ctx, ws, projectID)
		if listErr != nil {
			return Doc{}, listErr
		}
		if len(docs) >= MaxDocs {
			return Doc{}, ErrTooManyDocs
		}
	}
	raw, err := d.Render()
	if err != nil {
		return Doc{}, err
	}
	f, err := s.files.PutFile(ctx, ws, Kind, projectID, DocPath(d.Name), raw, actor)
	if err != nil {
		return Doc{}, err
	}
	d.UpdatedAt, d.UpdatedBy = f.UpdatedAt, f.UpdatedBy
	return d, nil
}

func (s *Store) DeleteDoc(ctx context.Context, ws, projectID, name, actor string) error {
	if err := ValidDocName(name); err != nil {
		return err
	}
	err := s.files.DeleteFile(ctx, ws, Kind, projectID, DocPath(name), actor)
	if errors.Is(err, agentstore.ErrNotFound) {
		return ErrDocNotFound
	}
	return err
}

func (s *Store) Revisions(ctx context.Context, ws, projectID, path string) ([]agentstore.Revision, error) {
	return s.files.ListRevisions(ctx, ws, Kind, projectID, path, 50)
}

func (s *Store) RevisionBody(ctx context.Context, ws, projectID string, id int64) (agentstore.Revision, []byte, error) {
	rev, err := s.files.GetRevision(ctx, ws, id)
	if err != nil {
		return agentstore.Revision{}, nil, err
	}
	if rev.Kind != Kind || rev.Owner != projectID {
		return agentstore.Revision{}, nil, ErrRevisionNotProject
	}
	body, err := s.files.RevisionBody(ctx, ws, id)
	return rev, body, err
}

func (s *Store) DeleteProject(ctx context.Context, ws, projectID string) error {
	_, err := s.files.DeleteOwner(ctx, ws, Kind, projectID)
	return err
}
