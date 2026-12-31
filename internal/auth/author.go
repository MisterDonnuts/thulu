package auth

import (
	"context"
	"net/http"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

type Author struct {
	Name  string
	Agent bool
}

func (a Author) Label() string {
	if a.Agent {
		return "agent:" + a.Name
	}
	return a.Name
}

const AuditorAgent = "auditor"

func (a Author) IsAuditor() bool { return a.Agent && a.Name == AuditorAgent }

const DevModeAuthorName = "user"

var ErrUnsigned error = apperr.Unauthenticated("auth.errors.unsigned")

func AuthorFromRequest(r *http.Request) (Author, error) {
	if r == nil {
		return Author{}, ErrUnsigned
	}
	return AuthorFromContext(r.Context())
}

func AuthorFromContext(ctx context.Context) (Author, error) {
	if IsAPIKeyAuthed(ctx) {
		if scope := APIKeyRunScope(ctx); scope.IsRun() {
			if scope.Agent == "" {
				return Author{}, ErrUnsigned
			}
			return Author{Name: scope.Agent, Agent: true}, nil
		}
		if name := APIKeyName(ctx); name != "" {
			return Author{Name: "key:" + name}, nil
		}
		return Author{Name: "key:" + APIKeyID(ctx)}, nil
	}
	if c := ClaimsFromContext(ctx); c != nil {
		if c.Email != "" {
			return Author{Name: c.Email}, nil
		}
		return Author{Name: "user:" + c.UserID}, nil
	}
	if DevSession(ctx) {
		return Author{Name: DevModeAuthorName}, nil
	}
	return Author{}, ErrUnsigned
}

func OwnerFromContext(ctx context.Context) string {
	if IsAPIKeyAuthed(ctx) {
		if APIKeyRunScope(ctx).IsRun() || APIKeyID(ctx) == "" {
			return ""
		}
		return "key:" + APIKeyID(ctx)
	}
	if c := ClaimsFromContext(ctx); c != nil {
		if c.UserID == "" {
			return ""
		}
		return "user:" + c.UserID
	}
	if DevSession(ctx) {
		return "dev:" + DevModeAuthorName
	}
	return ""
}
