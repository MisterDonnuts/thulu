package evidence

import "testing"

func TestPathTemplate(t *testing.T) {
	for in, want := range map[string]string{
		"/":                  "/",
		"/orders/8812/edit/": "/orders/:id/edit",
		"/settings/profile":  "/settings/profile",
		"/t/5f2c9a1be0d4":    "/t/:id",
		"/u/2c1d8a4e-1b2c-4d3e-8f90-1a2b3c4d5e6f": "/u/:id",
		"/p/blue-shirt-2024":                      "/p/blue-shirt-2024",
		"/s/aZ3kq9Lm2Pq7xR":                       "/s/:id",
	} {
		if got := PathTemplate(in); got != want {
			t.Errorf("%s = %s, want %s", in, got, want)
		}
	}
}

func TestFlowsAt(t *testing.T) {
	flows := []Flow{{Name: "login"}, {Name: "add", StartPath: "/products/:id"}, {Name: "pay", StartPath: "/checkout"}}
	got := FlowsAt(flows, "https://shop.example.com/products/42?x=1")
	if len(got) != 2 || got[0].Name != "add" || got[1].Name != "login" {
		t.Fatalf("%+v", got)
	}
	if !PathMatches("/a/{id}/b", "/a/7/b/") || PathMatches("/a/:id", "/a/7/b") || PathMatches("/a/b", "/a/c") {
		t.Fatal("path match")
	}
}
