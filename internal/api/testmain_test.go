package api

import (
	"os"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/edition/editiontest"
	"github.com/MisterDonnuts/thulu/internal/testgit"
)

func TestMain(m *testing.M) {
	os.Setenv("OCTOPUS_DEV_MODE", "1")
	os.Setenv("OCTOPUS_GIT_ALLOW_LOCAL_REMOTES", "1")
	editiontest.EnableAll()
	if err := testgit.IsolateHostConfig(); err != nil {
		panic(err)
	}
	os.Exit(m.Run())
}
