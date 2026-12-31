package evidence

import (
	"context"
	"database/sql"
	"encoding/json"
	"sort"
	"time"

	"github.com/MisterDonnuts/thulu/internal/apperr"
)

//i18n:ignore SQL migration
const migration11 = `
			CREATE TABLE IF NOT EXISTS jev_calls (
				id           BIGSERIAL PRIMARY KEY,
				recording_id TEXT NOT NULL REFERENCES evidence_recordings(id) ON DELETE CASCADE,
				at           TIMESTAMPTZ NOT NULL,
				status       INTEGER NOT NULL DEFAULT 0,
				ms           INTEGER NOT NULL DEFAULT 0,
				entry        JSONB NOT NULL DEFAULT '{}'
			);
			CREATE INDEX IF NOT EXISTS jev_calls_recording ON jev_calls (recording_id, id);`

//i18n:ignore SQL migration
const migration12 = `ALTER TABLE jev_calls ADD COLUMN IF NOT EXISTS request JSONB, ADD COLUMN IF NOT EXISTS answer JSONB`

//i18n:ignore SQL migration
const migration15 = `
			ALTER TABLE jev_calls ALTER COLUMN recording_id DROP NOT NULL;
			ALTER TABLE jev_calls ADD COLUMN IF NOT EXISTS task_id TEXT;
			CREATE INDEX IF NOT EXISTS jev_calls_task ON jev_calls (task_id, id) WHERE task_id IS NOT NULL;`

type DecisionRef struct {
	RecordingID string
	TaskID      string
}

func (r DecisionRef) column() (string, string) {
	if r.RecordingID != "" {
		return "recording_id", r.RecordingID
	}
	return "task_id", r.TaskID
}

const decisionLogMax = 600

const decisionRawMax = 200

type DecisionCall struct {
	ID      int64           `json:"id"`
	At      time.Time       `json:"at"`
	Status  int             `json:"status"`
	Ms      int             `json:"ms"`
	Entry   json.RawMessage `json:"entry"`
	Request json.RawMessage `json:"request,omitempty"`
	Answer  json.RawMessage `json:"answer,omitempty"`
}

type decisionOption struct {
	Option string  `json:"option"`
	Text   string  `json:"text,omitempty"`
	P      float64 `json:"p"`
}

type decision struct {
	Noul  *float64         `json:"noul,omitempty"`
	Score *string          `json:"score,omitempty"`
	Top   []decisionOption `json:"top,omitempty"`
}

type decisionState struct {
	Page struct {
		URL   string `json:"url"`
		Title string `json:"title"`
	} `json:"page"`
	History []string        `json:"history"`
	Parts   json.RawMessage `json:"parts"`
	Notes   []string        `json:"coach_notes"`
}

type decisionAnswer struct {
	Choice        string             `json:"choice"`
	Probabilities map[string]float64 `json:"probabilities"`
	Noul          *float64           `json:"noul"`
	Score         json.RawMessage    `json:"score"`
}

func DecisionEntry(state, questions, answer []byte) json.RawMessage {
	unreadable := []string{}
	var st decisionState
	if json.Unmarshal(state, &st) != nil {
		unreadable = append(unreadable, "state")
	}
	var qs map[string]struct {
		Criteria json.RawMessage `json:"criteria"`
	}
	if json.Unmarshal(questions, &qs) != nil {
		unreadable = append(unreadable, "questions")
	}
	var ans struct {
		Answers map[string]decisionAnswer `json:"answers"`
	}
	if json.Unmarshal(answer, &ans) != nil {
		unreadable = append(unreadable, "answer")
	}
	decisions := map[string]decision{}
	for name, a := range ans.Answers {
		texts := map[string]string{}
		if q, ok := qs[name]; ok && json.Unmarshal(q.Criteria, &texts) != nil {
			texts = map[string]string{}
		}
		decisions[name] = decisionOf(a, texts)
	}
	out := map[string]any{"url": st.Page.URL, "title": st.Page.Title, "history": lastLines(st.History, 3), "decisions": decisions}
	if len(st.Parts) > 0 && string(st.Parts) != "null" {
		out["parts"] = st.Parts
	}
	if len(st.Notes) > 0 {
		out["coach_notes"] = st.Notes
	}
	if len(unreadable) > 0 {
		out["unreadable"] = unreadable
	}
	b, err := json.Marshal(out)
	if err != nil {
		return json.RawMessage(`{}`)
	}
	return b
}

func decisionOf(a decisionAnswer, texts map[string]string) decision {
	d := decision{Noul: a.Noul}
	if len(a.Score) > 0 && string(a.Score) != "null" {
		s := string(a.Score)
		var str string
		if json.Unmarshal(a.Score, &str) == nil {
			s = str
		}
		d.Score = &s
	}
	for k, p := range a.Probabilities {
		d.Top = append(d.Top, decisionOption{Option: k, Text: cut(texts[k], 140), P: round2(p)})
	}
	sort.Slice(d.Top, func(i, j int) bool { return d.Top[i].P > d.Top[j].P })
	if len(d.Top) > 3 {
		d.Top = d.Top[:3]
	}
	return d
}

func lastLines(lines []string, n int) []string {
	if len(lines) > n {
		return lines[len(lines)-n:]
	}
	if lines == nil {
		return []string{}
	}
	return lines
}

func cut(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n]) + "…"
}

func round2(f float64) float64 { return float64(int(f*100+0.5)) / 100 }

func (s *Store) LogDecisionCall(ctx context.Context, ref DecisionRef, status int, took time.Duration, entry, request, answer []byte) error {
	col, id := ref.column()
	if id == "" {
		return nil
	}
	var recording, taskID any
	if ref.RecordingID != "" {
		recording = ref.RecordingID
	} else {
		taskID = ref.TaskID
	}
	if _, err := s.db.ExecContext(ctx, s.rb(`INSERT INTO jev_calls (recording_id, task_id, at, status, ms, entry, request, answer)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
		recording, taskID, time.Now().UTC(), status, took.Milliseconds(), string(entry), jsonOrNull(request), jsonOrNull(answer)); err != nil {
		return apperr.Wrap(err, "evidence.errors.decision_log_save")
	}
	if _, err := s.db.ExecContext(ctx, s.rb(`UPDATE jev_calls SET request = NULL, answer = NULL
		WHERE `+col+` = ? AND request IS NOT NULL AND id <= (
		SELECT id FROM jev_calls WHERE `+col+` = ? ORDER BY id DESC OFFSET ? LIMIT 1)`), id, id, decisionRawMax); err != nil {
		return apperr.Wrap(err, "evidence.errors.decision_log_save")
	}
	_, err := s.db.ExecContext(ctx, s.rb(`DELETE FROM jev_calls WHERE `+col+` = ? AND id <= (
		SELECT id FROM jev_calls WHERE `+col+` = ? ORDER BY id DESC OFFSET ? LIMIT 1)`), id, id, decisionLogMax)
	if err != nil {
		return apperr.Wrap(err, "evidence.errors.decision_log_save")
	}
	return nil
}

func jsonOrNull(b []byte) any {
	if len(b) == 0 || !json.Valid(b) {
		return nil
	}
	return string(b)
}

func (s *Store) DecisionLog(ctx context.Context, ref DecisionRef, full bool) ([]DecisionCall, error) {
	col, id := ref.column()
	rows, err := s.db.QueryContext(ctx, s.rb(`SELECT id, at, status, ms, entry, CASE WHEN ? THEN request END, CASE WHEN ? THEN answer END
		FROM jev_calls WHERE `+col+` = ? ORDER BY id`), full, full, id)
	if err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.decision_log_read")
	}
	defer func() { _ = rows.Close() }()
	out := []DecisionCall{}
	for rows.Next() {
		var c DecisionCall
		var entry string
		var request, answer sql.NullString
		if err := rows.Scan(&c.ID, &c.At, &c.Status, &c.Ms, &entry, &request, &answer); err != nil {
			return nil, apperr.Wrap(err, "evidence.errors.decision_log_read")
		}
		c.Entry = json.RawMessage(entry)
		if request.Valid {
			c.Request = json.RawMessage(request.String)
		}
		if answer.Valid {
			c.Answer = json.RawMessage(answer.String)
		}
		out = append(out, c)
	}
	if err := rows.Err(); err != nil {
		return nil, apperr.Wrap(err, "evidence.errors.decision_log_read")
	}
	return out, nil
}
