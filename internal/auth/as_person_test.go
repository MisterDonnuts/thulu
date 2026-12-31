package auth

import (
	"context"
	"testing"
)

func TestAsPerson(t *testing.T) {
	t.Parallel()
	keyed := withKeyAuth(context.Background(), &APIKeyInfo{ID: "k1", Role: RoleAdmin, Scope: RunScope{ChatID: "c1", Agent: "helper"}})

	ctx, ok := AsPerson(keyed, "user:u1", "ana@x.test", "ws1", RoleAdmin)
	if !ok || IsAPIKeyAuthed(ctx) || APIKeyRunScope(ctx).IsRun() {
		t.Fatalf("a person's context drops the key: ok=%v keyed=%v", ok, IsAPIKeyAuthed(ctx))
	}
	if a, err := AuthorFromContext(ctx); err != nil || a.Name != "ana@x.test" || a.Agent {
		t.Fatalf("author = %+v, %v", a, err)
	}
	if got := CallerRole(ctx); got != RoleAdmin {
		t.Fatalf("role = %q, want admin", got)
	}
	if OwnerFromContext(ctx) != "user:u1" {
		t.Fatalf("owner = %q", OwnerFromContext(ctx))
	}

	dev, ok := AsPerson(keyed, "dev:"+DevModeAuthorName, DevModeAuthorName, "ws1", RoleAdmin)
	on, _ := dev.Value(devSessionKey{}).(bool)
	if ok != DevMode() || !on || IsAPIKeyAuthed(dev) {
		t.Fatalf("the dev-mode person runs as the dev session, only in dev mode: ok=%v on=%v", ok, on)
	}
	if _, ok := AsPerson(keyed, "key:k2", "", "ws1", RoleAdmin); ok {
		t.Fatal("a key's owner is not a person")
	}
}
