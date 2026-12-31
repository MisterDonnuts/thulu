package usage

import (
	"context"
	"testing"
)

func TestOldClaudePricesAreUpdated(t *testing.T) {
	store := newTestStore(t)
	ctx := context.Background()
	exec := func(q string) {
		t.Helper()
		if _, err := store.db.ExecContext(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	exec(`DELETE FROM model_pricing WHERE model LIKE 'claude-%'`)
	exec(`UPDATE model_pricing SET in_per_mtok = 15, out_per_mtok = 75 WHERE model = 'opus'`)
	exec(`UPDATE model_pricing SET in_per_mtok = 2.5, out_per_mtok = 12 WHERE model = 'sonnet'`)
	for _, m := range attributionMigrations() {
		if m.ID >= 42 {
			exec(m.SQL)
		}
	}
	for model, want := range map[string][2]float64{
		"opus": {4, 20}, "claude-opus-5-6": {4, 20}, "claude-opus-4-8": {5, 25}, "sonnet": {2.5, 12},
	} {
		p, ok := store.PricingForModel(ctx, model)
		if !ok || !approxEqual(p.InPerMTok, want[0]) || !approxEqual(p.OutPerMTok, want[1]) {
			t.Errorf("%s = %+v, want %v", model, p, want)
		}
	}
}

func TestFreshInstallSeedsEveryPrice(t *testing.T) {
	all, err := newTestStore(t).AllPricing(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if want := len(DefaultPricing()); len(all) != want {
		t.Errorf("%d prices seeded, want %d", len(all), want)
	}
}
