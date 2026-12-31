//go:build !foss

package api

import (
	"context"
	"errors"
	"testing"

	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"

	"github.com/MisterDonnuts/thulu/internal/types"
)

func podGets(client *fake.Clientset) int {
	n := 0
	for _, a := range client.Actions() {
		if a.GetVerb() == "get" && a.GetResource().Resource == "pods" {
			n++
		}
	}
	return n
}

func TestKubeLauncherRemembersARunThatIsGone(t *testing.T) {
	rt, client, drv, agentsDir := restartRig(t)
	l := newKubeLauncher(context.Background(), rt, t.TempDir(), "", types.AllWorkspaces(types.NewCatalog(agentsDir)))
	launchContractRun(t, l, drv, "abc123", "coder-task-abc123-in_progress-1700000001")
	if err := rt.EnsureTenantNamespace(t.Context(), "ws-other"); err != nil {
		t.Fatal(err)
	}

	const reaped = "coder-task-abc123-in_progress-1600000000"
	if l.ContainerAlive(reaped) {
		t.Fatal("a pod that does not exist must not be alive")
	}
	before := podGets(client)
	for range 3 {
		if l.ContainerAlive(reaped) {
			t.Fatal("a reaped run came back alive")
		}
	}
	if got := podGets(client) - before; got != 0 {
		t.Errorf("asking again about a reaped run made %d pod GETs, want 0", got)
	}
}

func TestKubeLauncherRemembersARunThatTerminated(t *testing.T) {
	rt, client, drv, agentsDir := restartRig(t)
	l := newKubeLauncher(context.Background(), rt, t.TempDir(), "", types.AllWorkspaces(types.NewCatalog(agentsDir)))
	cid := launchContractRun(t, l, drv, "abc123", "coder-task-abc123-in_progress-1700000001")
	if !l.ContainerAlive(cid) {
		t.Fatal("a freshly launched pod must be alive")
	}
	drv.ForceExit(cid, 0)
	if l.ContainerAlive(cid) {
		t.Fatal("a terminated pod must not be alive")
	}
	before := podGets(client)
	if l.ContainerAlive(cid) {
		t.Fatal("a terminated run came back alive")
	}
	if got := podGets(client) - before; got != 0 {
		t.Errorf("asking again about a terminated run made %d pod GETs, want 0", got)
	}
	if _, ok := l.lookup(cid); !ok {
		t.Error("the run's record must survive until its exit watch reaps it")
	}
}

func TestKubeLauncherDoesNotCacheAnAPIError(t *testing.T) {
	rt, client, drv, agentsDir := restartRig(t)
	l := newKubeLauncher(context.Background(), rt, t.TempDir(), "", types.AllWorkspaces(types.NewCatalog(agentsDir)))
	cid := launchContractRun(t, l, drv, "abc123", "coder-task-abc123-in_progress-1700000001")

	failing := true
	client.PrependReactor("get", "pods", func(k8stesting.Action) (bool, runtime.Object, error) {
		if failing {
			return true, nil, errors.New("apiserver unavailable")
		}
		return false, nil, nil
	})
	if l.ContainerAlive(cid) {
		t.Fatal("an unreadable pod answers not alive")
	}
	failing = false
	if !l.ContainerAlive(cid) {
		t.Error("after the API recovered the live pod must read alive again")
	}

	failing = true
	const unknown = "coder-task-zzz-in_progress-1600000000"
	l.ContainerAlive(unknown)
	failing = false
	before := podGets(client)
	l.ContainerAlive(unknown)
	if podGets(client) == before {
		t.Error("a lookup that failed must not be cached as gone")
	}
}
