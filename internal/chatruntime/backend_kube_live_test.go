//go:build !foss

package chatruntime

import (
	"context"
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"

	"github.com/MisterDonnuts/thulu/ee/kuberuntime"
)

func TestKubeBrowserLiveTargetsThePodsExecAgentWithItsToken(t *testing.T) {
	client := fake.NewClientset()
	rt, err := kuberuntime.NewWithClient(client, kuberuntime.Config{})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	ns := "tenant-acme"
	if _, err := client.CoreV1().Namespaces().Create(ctx, &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{
		Name: ns, Labels: map[string]string{kuberuntime.LabelPlane: "data"}}}, metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	if _, err := client.CoreV1().Pods(ns).Create(ctx, &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "chat-1", Namespace: ns}},
		metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	b := newKubeBackend(rt, "")
	if _, err := b.BrowserLive(ctx, "chat-1"); LiveCode(err) != "key_lost" {
		t.Errorf("no exec token: err = %v, want key_lost", err)
	}
	b.tokens["chat-1"] = "tok-1"
	target, err := b.BrowserLive(ctx, "chat-1")
	if err != nil {
		t.Fatalf("BrowserLive: %v", err)
	}
	if target.URL != "http://chat-1.tenant-acme.svc:8587/browser/live" {
		t.Errorf("URL = %q", target.URL)
	}
	if target.Header.Get("Authorization") != "Bearer tok-1" {
		t.Errorf("Authorization = %q", target.Header.Get("Authorization"))
	}
}
