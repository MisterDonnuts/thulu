package mcp

import (
	"io/fs"
	"reflect"
	"sort"
	"testing"

	"gopkg.in/yaml.v3"

	"github.com/MisterDonnuts/thulu/tools"
)

// The proxy lets a list through unfiltered when it names a group the server expands; a group added
// to a tool.yaml but missing here would be filtered by name and refuse every one of its tools.
func TestServerGroupsMatchToolYAML(t *testing.T) {
	files, err := fs.Glob(tools.Native(), "*/tool.yaml")
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string][]string{}
	for _, f := range files {
		raw, err := fs.ReadFile(tools.Native(), f)
		if err != nil {
			t.Fatal(err)
		}
		var y struct {
			Name   string            `yaml:"name"`
			Groups map[string]string `yaml:"groups"`
		}
		if err := yaml.Unmarshal(raw, &y); err != nil {
			t.Fatalf("%s: %v", f, err)
		}
		if len(y.Groups) == 0 {
			continue
		}
		var names []string
		for g := range y.Groups {
			names = append(names, g)
		}
		sort.Strings(names)
		seen[y.Name] = names
	}
	want := map[string][]string{}
	for server, groups := range serverGroups {
		g := append([]string(nil), groups...)
		sort.Strings(g)
		want[server] = g
	}
	if !reflect.DeepEqual(seen, want) {
		t.Errorf("tool.yaml groups = %v, serverGroups = %v", seen, want)
	}
}
