package evidence_test

import (
	"context"
	"strings"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/evidence"
)

func envIDs(ids ...string) *[]string { return &ids }

func TestAccountReachesLinkedEnvironmentsOnly(t *testing.T) {
	s := newStore(t)
	ctx := context.Background()
	staging := mustEnv(t, s, "ws", "Staging")
	prod := mustEnv(t, s, "ws", "Prod")
	pw := "hunter2"
	a, err := s.CreateAccount(ctx, "ws", "ana", evidence.AccountInput{Name: "Admin de staging",
		Fields: map[string]*string{"email": strPtr("qa@example.com"), "PASSWORD": &pw}, EnvironmentIDs: envIDs(staging.ID)})
	if err != nil {
		t.Fatal(err)
	}
	if a.Prefix != "ADMIN_DE_STAGING" || strings.Join(a.SecretNames, ",") != "ADMIN_DE_STAGING_EMAIL,ADMIN_DE_STAGING_PASSWORD" {
		t.Fatalf("names: %s %v", a.Prefix, a.SecretNames)
	}
	var sealed string
	if err := s.DB().QueryRow(`SELECT fields_sealed FROM test_accounts WHERE id = $1`, a.ID).Scan(&sealed); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(sealed, pw) || strings.Contains(sealed, "qa@example.com") {
		t.Fatal("account stored in clear")
	}

	e, err := s.GetEnvironment(ctx, "ws", staging.ID)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(e.SecretNames, ",") != "ADMIN_DE_STAGING_EMAIL,ADMIN_DE_STAGING_PASSWORD" || len(e.Accounts) != 1 || e.Accounts[0].ID != a.ID {
		t.Fatalf("staging: %v %+v", e.SecretNames, e.Accounts)
	}
	got, err := s.Secrets(ctx, "ws", staging.ID)
	if err != nil || got["ADMIN_DE_STAGING_PASSWORD"] != pw || got["ADMIN_DE_STAGING_EMAIL"] != "qa@example.com" {
		t.Fatalf("secrets: %v %v", got, err)
	}
	if got, _ := s.Secrets(ctx, "ws", prod.ID); len(got) != 0 {
		t.Fatalf("unlinked env got the account: %v", got)
	}

	if _, err := s.UpdateAccount(ctx, "ws", a.ID, evidence.AccountInput{EnvironmentIDs: envIDs(prod.ID)}); err != nil {
		t.Fatal(err)
	}
	if got, _ := s.Secrets(ctx, "ws", staging.ID); len(got) != 0 {
		t.Fatalf("old env kept the account: %v", got)
	}
	if got, _ := s.Secrets(ctx, "ws", prod.ID); got["ADMIN_DE_STAGING_PASSWORD"] != pw {
		t.Fatalf("new env: %v", got)
	}

	pw2 := "correct horse"
	a, err = s.UpdateAccount(ctx, "ws", a.ID, evidence.AccountInput{Name: "Admin", Fields: map[string]*string{"PASSWORD": &pw2, "EMAIL": nil}})
	if err != nil {
		t.Fatal(err)
	}
	if a.Name != "Admin" || a.Prefix != "ADMIN_DE_STAGING" || strings.Join(a.Fields, ",") != "PASSWORD" || strings.Join(a.EnvironmentIDs, ",") != prod.ID {
		t.Fatalf("update: %+v", a)
	}
	if got, _ := s.Secrets(ctx, "ws", prod.ID); got["ADMIN_DE_STAGING_PASSWORD"] != pw2 || len(got) != 1 {
		t.Fatalf("after update: %v", got)
	}
	if _, err := s.UpdateAccount(ctx, "ws", a.ID, evidence.AccountInput{Prefix: "OTHER"}); apperr.KindOf(err) != apperr.KindInvalid {
		t.Fatalf("prefix change accepted: %v", err)
	}
	if _, err := s.UpdateAccount(ctx, "ws", a.ID, evidence.AccountInput{Fields: map[string]*string{"PASSWORD": nil}}); apperr.KindOf(err) != apperr.KindInvalid {
		t.Fatalf("account left with no fields: %v", err)
	}

	if _, err := s.GetAccount(ctx, "other", a.ID); apperr.KindOf(err) != apperr.KindNotFound {
		t.Fatalf("other workspace read the account: %v", err)
	}
	if err := s.DeleteAccount(ctx, "ws", a.ID); err != nil {
		t.Fatal(err)
	}
	if e, _ := s.GetEnvironment(ctx, "ws", prod.ID); len(e.SecretNames) != 0 || len(e.Accounts) != 0 {
		t.Fatalf("deleted account still on env: %v", e.SecretNames)
	}
}

func TestAccountNamesNeverClash(t *testing.T) {
	s := newStore(t)
	ctx := context.Background()
	env := mustEnv(t, s, "ws", "Staging")
	other := mustEnv(t, s, "ws", "QA")
	if _, err := s.SetSecrets(ctx, "ws", env.ID, map[string]*string{"QA_PASSWORD": strPtr("x")}); err != nil {
		t.Fatal(err)
	}
	in := evidence.AccountInput{Name: "QA", Fields: map[string]*string{"PASSWORD": strPtr("y")}, EnvironmentIDs: envIDs(env.ID)}
	if _, err := s.CreateAccount(ctx, "ws", "ana", in); apperr.KindOf(err) != apperr.KindConflict {
		t.Fatalf("clash with the env's own secret: %v", err)
	}
	if n := countAccounts(t, s); n != 0 {
		t.Fatalf("refused account was kept: %d", n)
	}
	in.EnvironmentIDs = envIDs(other.ID)
	a, err := s.CreateAccount(ctx, "ws", "ana", in)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateAccount(ctx, "ws", "ana", evidence.AccountInput{Name: "qa", Fields: map[string]*string{"USER": strPtr("z")}}); apperr.KindOf(err) != apperr.KindConflict {
		t.Fatalf("same prefix twice: %v", err)
	}
	if _, err := s.SetSecrets(ctx, "ws", other.ID, map[string]*string{"QA_PASSWORD": strPtr("w")}); apperr.KindOf(err) != apperr.KindConflict {
		t.Fatalf("env secret took an account's name: %v", err)
	}
	if _, err := s.SetSecrets(ctx, "ws", other.ID, map[string]*string{"QA_PASSWORD": nil}); err != nil {
		t.Fatalf("remove of an account name: %v", err)
	}
	if got, _ := s.Secrets(ctx, "ws", other.ID); got["QA_PASSWORD"] != "y" {
		t.Fatalf("account value lost: %v", got)
	}
	if _, err := s.UpdateAccount(ctx, "ws", a.ID, evidence.AccountInput{EnvironmentIDs: envIDs("nope")}); apperr.KindOf(err) != apperr.KindNotFound {
		t.Fatalf("unknown env linked: %v", err)
	}
	if _, err := s.CreateAccount(ctx, "ws", "ana", evidence.AccountInput{Name: "x", Fields: map[string]*string{"bad-name!": strPtr("1")}}); apperr.KindOf(err) != apperr.KindInvalid {
		t.Fatalf("bad field: %v", err)
	}
}

func countAccounts(t *testing.T, s *evidence.Store) int {
	t.Helper()
	var n int
	if err := s.DB().QueryRow(`SELECT COUNT(*) FROM test_accounts`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestAccountPrefix(t *testing.T) {
	for in, want := range map[string]string{
		"Admin de staging":                   "ADMIN_DE_STAGING",
		"  qa  ":                             "QA",
		"2FA user":                           "ACCOUNT_2FA_USER",
		"Cliente común (B)":                  "CLIENTE_COMUN_B",
		"una cuenta con un nombre muy largo": "UNA_CUENTA_CON_UN_NO",
	} {
		if got := evidence.AccountPrefix(in); got != want {
			t.Errorf("%q: got %q want %q", in, got, want)
		}
	}
}
