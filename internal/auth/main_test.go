package auth

import (
	"os"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/edition/editiontest"
)

func TestMain(m *testing.M) {
	editiontest.EnableAll()
	os.Exit(m.Run())
}
