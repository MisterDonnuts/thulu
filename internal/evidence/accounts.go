package evidence

import (
	"context"
	"database/sql"
	"encoding/json"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/MisterDonnuts/thulu/internal/apperr"
	"github.com/MisterDonnuts/thulu/internal/secretbox"
)

const LabelAccounts = secretbox.LabelTestAccounts

const (
	maxAccountFields = 10
	maxAccountName   = 80
)

var accountFieldRe = regexp.MustCompile(`^[A-Z][A-Z0-9_]{0,19}$`)

//i18n:ignore SQL migration
const migration9 = `
			CREATE TABLE IF NOT EXISTS test_accounts (
				id            TEXT PRIMARY KEY,
				workspace_id  TEXT NOT NULL,
				name          TEXT NOT NULL,
				prefix        TEXT NOT NULL,
				fields        JSONB NOT NULL DEFAULT '[]',
				secret_names  JSONB NOT NULL DEFAULT '[]',
				fields_sealed TEXT NOT NULL DEFAULT '',
				created_by    TEXT NOT NULL DEFAULT '',
				created_at    TIMESTAMPTZ NOT NULL,
				updated_at    TIMESTAMPTZ NOT NULL,
				UNIQUE (workspace_id, prefix)
			);
			CREATE TABLE IF NOT EXISTS test_account_environments (
				account_id     TEXT NOT NULL REFERENCES test_accounts(id) ON DELETE CASCADE,
				environment_id TEXT NOT NULL REFERENCES evidence_environments(id) ON DELETE CASCADE,
				linked_at      TIMESTAMPTZ NOT NULL,
				PRIMARY KEY (account_id, environment_id)
			);
			CREATE INDEX IF NOT EXISTS idx_test_account_environments_env ON test_account_environments(environment_id);`

//i18n:ignore SQL fragment
const linkedAccountNames = `COALESCE((SELECT jsonb_agg(n.value) FROM test_account_environments ae
		JOIN test_accounts a ON a.id = ae.account_id CROSS JOIN LATERAL jsonb_array_elements(a.secret_names) AS n
		WHERE ae.environment_id = e.id), '[]'::jsonb)`

//i18n:ignore SQL fragment
const linkedAccounts = `COALESCE((SELECT jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'secret_names', a.secret_names)
		ORDER BY LOWER(a.name)) FROM test_account_environments ae JOIN test_accounts a ON a.id = ae.account_id
		WHERE ae.environment_id = e.id), '[]'::jsonb)`

type Account struct {
	ID             string    `json:"id"`
	WorkspaceID    string    `json:"workspace_id"`
	Name           string    `json:"name"`
	Prefix         string    `json:"prefix"`
	Fields         []string  `json:"fields"`
	SecretNames    []string  `json:"secret_names"`
	EnvironmentIDs []string  `json:"environment_ids"`
	CreatedBy      string    `json:"created_by"`
	CreatedAt      time.Time `json:"created_at"`
	UpdatedAt      time.Time `json:"updated_at"`
}

type LinkedAccount struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	SecretNames []string `json:"secret_names"`
}

type AccountInput struct {
	Name           string             `json:"name"`
	Prefix         string             `json:"prefix"`
	Fields         map[string]*string `json:"fields"`
	EnvironmentIDs *[]string          `json:"environment_ids"`
}

var unaccent = strings.NewReplacer("á", "a", "é", "e", "í", "i", "ó", "o", "ú", "u", "ü", "u", "ñ", "n",
	"Á", "A", "É", "E", "Í", "I", "Ó", "O", "Ú", "U", "Ü", "U", "Ñ", "N", "ç", "c", "Ç", "C", "ã", "a", "õ", "o")

func AccountPrefix(name string) string {
	var b strings.Builder
	under := false
	for _, r := range strings.ToUpper(unaccent.Replace(strings.TrimSpace(name))) {
		switch {
		case r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
			b.WriteRune(r)
			under = false
		case !under && b.Len() > 0:
			b.WriteByte('_')
			under = true
		}
	}
	p := strings.TrimRight(b.String(), "_")
	if p != "" && (p[0] < 'A' || p[0] > 'Z') {
		p = "ACCOUNT_" + p
	}
	if len(p) > 20 {
		p = strings.TrimRight(p[:20], "_")
	}
	return p
}

//i18n:ignore SQL column list
const accountCols = `a.id, a.workspace_id, a.name, a.prefix, a.fields::text, a.secret_names::text, a.created_by,
	a.created_at, a.updated_at, COALESCE((SELECT jsonb_agg(x.environment_id ORDER BY x.environment_id)
		FROM test_account_environments x WHERE x.account_id = a.id), '[]'::jsonb)::text`

func scanAccount(r rowScanner) (Account, error) {
	var a Account
	var fields, names, envs string
	if err := r.Scan(&a.ID, &a.WorkspaceID, &a.Name, &a.Prefix, &fields, &names, &a.CreatedBy, &a.CreatedAt,
		&a.UpdatedAt, &envs); err != nil {
		return a, err
	}
	for _, p := range []struct {
		raw string
		dst *[]string
	}{{fields, &a.Fields}, {names, &a.SecretNames}, {envs, &a.EnvironmentIDs}} {
		if err := json.Unmarshal([]byte(p.raw), p.dst); err != nil {
			return a, err
		}
		if *p.dst == nil {
			*p.dst = []string{}
		}
	}
	a.CreatedAt, a.UpdatedAt = a.CreatedAt.UTC(), a.UpdatedAt.UTC()
	return a, nil
}

func (s *Store) ListAccounts(ctx context.Context, ws string) ([]Account, error) {
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT `+accountCols+` FROM test_accounts a
		WHERE a.workspace_id = ? ORDER BY LOWER(a.name), a.id`), ws)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_accounts")
	}
	defer func() { _ = rows.Close() }()
	out := []Account{}
	for rows.Next() {
		a, err := scanAccount(rows)
		if err != nil {
			return nil, apperr.Wrap(err, "evidence.errors.list_accounts")
		}
		out = append(out, a)
	}
	if err := rows.Err(); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_accounts")
	}
	return out, nil
}

func (s *Store) GetAccount(ctx context.Context, ws, id string) (*Account, error) {
	a, err := scanAccount(s.db.QueryRowContext(ctx, s.rb(`SELECT `+accountCols+` FROM test_accounts a
		WHERE a.workspace_id = ? AND a.id = ?`), ws, id))
	if err != nil {
		return nil, notFound(err, "evidence.errors.account_not_found", "id", id)
	}
	return &a, nil
}

func accountName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return "", apperr.Invalid("evidence.errors.account_name_required")
	}
	if utf8.RuneCountInString(name) > maxAccountName {
		return "", apperr.Invalid("evidence.errors.account_name_too_long", "max", maxAccountName)
	}
	return name, nil
}

func accountFields(prefix string, cur map[string]string, in map[string]*string) (map[string]string, error) {
	out := map[string]string{}
	for k, v := range cur {
		out[k] = v
	}
	for k, v := range in {
		key := strings.ToUpper(strings.TrimSpace(k))
		if !accountFieldRe.MatchString(key) || !ValidSecretName(prefix+"_"+key) {
			return nil, apperr.Invalid("evidence.errors.account_field_invalid", "name", k)
		}
		if v == nil {
			delete(out, key)
			continue
		}
		if *v == "" {
			return nil, apperr.Invalid("evidence.errors.account_field_empty", "name", key)
		}
		if len(*v) > maxSecretValue {
			return nil, apperr.Invalid("evidence.errors.secret_too_long", "name", key)
		}
		out[key] = *v
	}
	if len(out) == 0 {
		return nil, apperr.Invalid("evidence.errors.account_fields_required")
	}
	if len(out) > maxAccountFields {
		return nil, apperr.Invalid("evidence.errors.account_too_many_fields", "max", maxAccountFields)
	}
	return out, nil
}

func sealAccount(prefix string, fields map[string]string) (keys, names []string, sealed string, err error) {
	for k := range fields {
		keys = append(keys, k)
	}
	sortStrings(keys)
	for _, k := range keys {
		names = append(names, prefix+"_"+k)
	}
	plain, err := json.Marshal(fields)
	if err != nil {
		return nil, nil, "", apperr.Wrap(err, "evidence.errors.seal_secrets")
	}
	if sealed, err = secretbox.Encrypt(LabelAccounts, string(plain)); err != nil {
		return nil, nil, "", apperr.Wrap(err, "evidence.errors.seal_secrets")
	}
	return keys, names, sealed, nil
}

func openAccount(sealed string) (map[string]string, error) {
	out := map[string]string{}
	if sealed == "" {
		return out, nil
	}
	plain, err := secretbox.Decrypt(LabelAccounts, sealed)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.open_secrets")
	}
	if err = json.Unmarshal([]byte(plain), &out); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.open_secrets")
	}
	return out, nil
}

func (s *Store) CreateAccount(ctx context.Context, ws, by string, in AccountInput) (*Account, error) {
	name, err := accountName(in.Name)
	if err != nil {
		return nil, err
	}
	prefix := strings.ToUpper(strings.TrimSpace(in.Prefix))
	if prefix == "" {
		prefix = AccountPrefix(name)
	}
	if !ValidSecretName(prefix) || len(prefix) > 20 {
		return nil, apperr.Invalid("evidence.errors.account_prefix_invalid", "prefix", prefix)
	}
	fields, err := accountFields(prefix, nil, in.Fields)
	if err != nil {
		return nil, err
	}
	keys, names, sealed, err := sealAccount(prefix, fields)
	if err != nil {
		return nil, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.begin")
	}
	defer func() { _ = tx.Rollback() }()
	id, now := newID(), time.Now().UTC()
	_, err = tx.ExecContext(ctx, s.rb(`INSERT INTO test_accounts (id, workspace_id, name, prefix, fields, secret_names,
		fields_sealed, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, CAST(? AS jsonb), CAST(? AS jsonb), ?, ?, ?, ?)`),
		id, ws, name, prefix, jsonText(keys), jsonText(names), sealed, by, now, now)
	if isUniqueViolation(err) {
		return nil, apperr.Conflict("evidence.errors.account_prefix_taken", "prefix", prefix)
	}
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.save_account")
	}
	envs := []string{}
	if in.EnvironmentIDs != nil {
		envs = *in.EnvironmentIDs
	}
	err = s.setAccountLinks(ctx, tx, ws, id, names, envs)
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.commit")
	}
	return s.GetAccount(ctx, ws, id)
}

func (s *Store) UpdateAccount(ctx context.Context, ws, id string, in AccountInput) (*Account, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.begin")
	}
	defer func() { _ = tx.Rollback() }()
	var name, prefix, sealed string
	err = tx.QueryRowContext(ctx, s.rb(`SELECT name, prefix, fields_sealed FROM test_accounts
		WHERE workspace_id = ? AND id = ? FOR UPDATE`), ws, id).Scan(&name, &prefix, &sealed)
	if err != nil {
		return nil, notFound(err, "evidence.errors.account_not_found", "id", id)
	}
	if p := strings.ToUpper(strings.TrimSpace(in.Prefix)); p != "" && p != prefix {
		return nil, apperr.Invalid("evidence.errors.account_prefix_fixed", "prefix", prefix)
	}
	if strings.TrimSpace(in.Name) != "" {
		if name, err = accountName(in.Name); err != nil {
			return nil, err
		}
	}
	cur, err := openAccount(sealed)
	if err != nil {
		return nil, err
	}
	fields, err := accountFields(prefix, cur, in.Fields)
	if err != nil {
		return nil, err
	}
	keys, names, sealed, err := sealAccount(prefix, fields)
	if err != nil {
		return nil, err
	}
	if _, err = tx.ExecContext(ctx, s.rb(`UPDATE test_accounts SET name = ?, fields = CAST(? AS jsonb),
		secret_names = CAST(? AS jsonb), fields_sealed = ?, updated_at = ? WHERE id = ?`),
		name, jsonText(keys), jsonText(names), sealed, time.Now().UTC(), id); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.save_account")
	}
	var envs []string
	if in.EnvironmentIDs != nil {
		envs = *in.EnvironmentIDs
	} else if envs, err = accountEnvIDs(ctx, tx, s.rb, id); err != nil {
		return nil, err
	}
	err = s.setAccountLinks(ctx, tx, ws, id, names, envs)
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.commit")
	}
	return s.GetAccount(ctx, ws, id)
}

func (s *Store) DeleteAccount(ctx context.Context, ws, id string) error {
	res, err := s.db.ExecContext(ctx, s.rb(`DELETE FROM test_accounts WHERE workspace_id = ? AND id = ?`), ws, id)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.save_account")
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return apperr.NotFound("evidence.errors.account_not_found", "id", id)
	}
	return nil
}

func accountEnvIDs(ctx context.Context, q queryRows, rb func(string) string, id string) ([]string, error) {
	rows, err := q.QueryContext(ctx, rb(`SELECT environment_id FROM test_account_environments WHERE account_id = ?`), id)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_accounts")
	}
	defer func() { _ = rows.Close() }()
	out := []string{}
	for rows.Next() {
		var e string
		if err := rows.Scan(&e); err != nil {
			return nil, apperr.Wrap(err, "evidence.errors.list_accounts")
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

func linkedNames(ctx context.Context, q queryRows, rb func(string) string, envID, except string) (map[string]string, error) {
	rows, err := q.QueryContext(ctx, rb(`SELECT a.name, a.secret_names::text FROM test_account_environments ae
		JOIN test_accounts a ON a.id = ae.account_id WHERE ae.environment_id = ? AND a.id <> ?`), envID, except)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.list_accounts")
	}
	defer func() { _ = rows.Close() }()
	out := map[string]string{}
	for rows.Next() {
		var name, raw string
		if err := rows.Scan(&name, &raw); err != nil {
			return nil, apperr.Wrap(err, "evidence.errors.list_accounts")
		}
		var names []string
		if err := json.Unmarshal([]byte(raw), &names); err != nil {
			return nil, apperr.Wrap(err, "evidence.errors.list_accounts")
		}
		for _, n := range names {
			out[n] = name
		}
	}
	return out, rows.Err()
}

func (s *Store) setAccountLinks(ctx context.Context, tx *sql.Tx, ws, id string, names, envIDs []string) error {
	envs := uniqueIDs(envIDs)
	for _, envID := range envs {
		if err := s.accountFits(ctx, tx, ws, id, envID, names); err != nil {
			return err
		}
	}
	if _, err := tx.ExecContext(ctx, s.rb(`DELETE FROM test_account_environments WHERE account_id = ?`), id); err != nil {
		return apperr.Wrap(err, "evidence.errors.save_account")
	}
	now := time.Now().UTC()
	for _, envID := range envs {
		if _, err := tx.ExecContext(ctx, s.rb(`INSERT INTO test_account_environments (account_id, environment_id, linked_at)
			VALUES (?, ?, ?)`), id, envID, now); err != nil {
			return apperr.Wrap(err, "evidence.errors.save_account")
		}
	}
	return nil
}

func uniqueIDs(ids []string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, e := range ids {
		if e = strings.TrimSpace(e); e != "" && !seen[e] {
			seen[e] = true
			out = append(out, e)
		}
	}
	return out
}

func (s *Store) accountFits(ctx context.Context, tx *sql.Tx, ws, id, envID string, names []string) error {
	var label, ownRaw string
	err := tx.QueryRowContext(ctx, s.rb(`SELECT COALESCE(NULLIF(pe.display_name, ''), pe.name, e.name), e.secret_names::text
		FROM evidence_environments e
		LEFT JOIN project_environments pe ON e.kind = 'project' AND pe.id = e.project_environment_id
		WHERE e.workspace_id = ? AND e.id = ? FOR UPDATE OF e`), ws, envID).Scan(&label, &ownRaw)
	if err != nil {
		return notFound(err, "evidence.errors.env_not_found", "id", envID)
	}
	var own []string
	err = json.Unmarshal([]byte(ownRaw), &own)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.list_envs")
	}
	others, err := linkedNames(ctx, tx, s.rb, envID, id)
	if err != nil {
		return err
	}
	for _, n := range names {
		if contains(own, n) {
			return apperr.Conflict("evidence.errors.account_clash_env", "name", n, "env", label)
		}
		if owner, ok := others[n]; ok {
			return apperr.Conflict("evidence.errors.account_clash_account", "name", n, "env", label, "account", owner)
		}
	}
	if len(own)+len(others)+len(names) > maxSecrets {
		return apperr.Invalid("evidence.errors.too_many_secrets_on", "max", maxSecrets, "env", label)
	}
	return nil
}

func (s *Store) linkedAccountSecrets(ctx context.Context, ws, envID string) (map[string]string, error) {
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT a.prefix, a.fields_sealed FROM test_account_environments ae
		JOIN test_accounts a ON a.id = ae.account_id WHERE ae.environment_id = ? AND a.workspace_id = ?`), envID, ws)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.open_secrets")
	}
	defer func() { _ = rows.Close() }()
	type sealedAccount struct{ prefix, sealed string }
	var all []sealedAccount
	for rows.Next() {
		var a sealedAccount
		if err := rows.Scan(&a.prefix, &a.sealed); err != nil {
			return nil, apperr.Wrap(err, "evidence.errors.open_secrets")
		}
		all = append(all, a)
	}
	if err := rows.Err(); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.open_secrets")
	}
	out := map[string]string{}
	for _, a := range all {
		fields, err := openAccount(a.sealed)
		if err != nil {
			return nil, err
		}
		for k, v := range fields {
			out[a.prefix+"_"+k] = v
		}
	}
	return out, nil
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}
