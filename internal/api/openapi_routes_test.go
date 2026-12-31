package api

import (
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/MisterDonnuts/thulu/internal/assistant"
	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/credentials"
	"github.com/MisterDonnuts/thulu/internal/workloadid"
)

var documentedPrefixes = []string{"/assistant", "/credentials"}

func underDocumentedPrefix(path string) bool {
	return slices.ContainsFunc(documentedPrefixes, func(p string) bool {
		return path == p || strings.HasPrefix(path, p+"/")
	})
}

type registeredRoute struct {
	pattern string
	role    auth.Role
}

func registeredRoutes(t *testing.T) []registeredRoute {
	t.Helper()
	names, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	consts := map[string]ast.Expr{}
	var calls []*ast.CallExpr
	for _, name := range names {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		file, err := parser.ParseFile(token.NewFileSet(), name, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		ast.Inspect(file, func(n ast.Node) bool {
			switch n := n.(type) {
			case *ast.ValueSpec:
				for i, name := range n.Names {
					if i < len(n.Values) {
						consts[name.Name] = n.Values[i]
					}
				}
			case *ast.CallExpr:
				if sel, ok := n.Fun.(*ast.SelectorExpr); ok && len(n.Args) == 2 &&
					(sel.Sel.Name == "Handle" || sel.Sel.Name == "HandleFunc") {
					calls = append(calls, n)
				}
			}
			return true
		})
	}
	out := make([]registeredRoute, 0, len(calls))
	for _, c := range calls {
		pattern := constantText(consts, c.Args[0])
		method, path, _ := strings.Cut(pattern, " ")
		if family, _, _ := strings.Cut(strings.TrimPrefix(path, "/"), "/"); strings.Contains(family, unreadText) ||
			(strings.Contains(method, unreadText) && underDocumentedPrefix(path)) {
			t.Fatalf("cannot read the route %q: write its pattern with constants of this package", pattern)
		}
		out = append(out, registeredRoute{pattern: pattern, role: gateRole(t, c.Args[1])})
	}
	return out
}

const unreadText = "?"

func constantText(consts map[string]ast.Expr, e ast.Expr) string {
	switch e := e.(type) {
	case *ast.BasicLit:
		if s, err := strconv.Unquote(e.Value); err == nil {
			return s
		}
	case *ast.Ident:
		if v, ok := consts[e.Name]; ok {
			return constantText(consts, v)
		}
	case *ast.SelectorExpr:
		switch e.Sel.Name {
		case "DiscoveryPath":
			return workloadid.DiscoveryPath
		case "JWKSPath":
			return workloadid.JWKSPath
		}
	case *ast.BinaryExpr:
		return constantText(consts, e.X) + constantText(consts, e.Y)
	}
	return unreadText
}

func gateRole(t *testing.T, handler ast.Expr) auth.Role {
	t.Helper()
	call, ok := handler.(*ast.CallExpr)
	if !ok || len(call.Args) == 0 {
		return ""
	}
	if fn, ok := call.Fun.(*ast.Ident); !ok || fn.Name != "rr" {
		return ""
	}
	sel, ok := call.Args[0].(*ast.SelectorExpr)
	if !ok {
		t.Fatalf("a route is gated with a role this test cannot read: %s", reflect.TypeOf(call.Args[0]))
	}
	role, ok := map[string]auth.Role{
		"RoleViewer": auth.RoleViewer, "RoleDeveloper": auth.RoleDeveloper,
		"RoleAdmin": auth.RoleAdmin, "RoleOwner": auth.RoleOwner,
	}[sel.Sel.Name]
	if !ok {
		t.Fatalf("unknown role %s", sel.Sel.Name)
	}
	return role
}

func TestOpenAPISpec_HasEveryAssistantAndCredentialRoute(t *testing.T) {
	peopleOnly := map[string]bool{"PUT /assistant": true, "POST /assistant/wake": true}
	spec := buildOpenAPISpec("en")
	registered := map[string]bool{}
	perPrefix := map[string]int{}
	for _, route := range registeredRoutes(t) {
		method, path, ok := strings.Cut(route.pattern, " ")
		if !ok || !underDocumentedPrefix(path) {
			continue
		}
		registered[route.pattern] = true
		perPrefix["/"+strings.Split(path, "/")[1]]++
		op, ok := spec.Paths[path][strings.ToLower(method)]
		if !ok {
			t.Errorf("%s is registered and is not in the OpenAPI document", route.pattern)
			continue
		}
		if op.MinRole != route.role {
			t.Errorf("%s: the document says it needs the role %q, the router %q", route.pattern, op.MinRole, route.role)
		}
		if public := route.role == ""; public != (len(op.Security) == 0) {
			t.Errorf("%s: public in the router = %v, the document's security is %v", route.pattern, public, op.Security)
		}
		want := auth.PermissionForRequest(method, path)
		if route.role == "" || peopleOnly[route.pattern] {
			want = ""
		}
		if op.Permission != want {
			t.Errorf("%s: the document says an API key needs the permission %q, want %q", route.pattern, op.Permission, want)
		}
	}
	for _, p := range documentedPrefixes {
		if perPrefix[p] == 0 {
			t.Errorf("read no route under %s: this test lost track of the router", p)
		}
	}
	for path, ops := range spec.Paths {
		if !underDocumentedPrefix(path) {
			continue
		}
		for method := range ops {
			if route := strings.ToUpper(method) + " " + path; !registered[route] {
				t.Errorf("%s is in the OpenAPI document and is not registered", route)
			}
		}
	}
}

func TestOpenAPISpec_EveryReferenceExists(t *testing.T) {
	raw, err := json.Marshal(buildOpenAPISpec("en"))
	if err != nil {
		t.Fatal(err)
	}
	schemas := buildOpenAPISpec("en").Components.Schemas
	for _, m := range regexp.MustCompile(`"\$ref":"#/components/schemas/([^"]+)"`).FindAllStringSubmatch(string(raw), -1) {
		if _, ok := schemas[m[1]]; !ok {
			t.Errorf("the document refers to the schema %s and does not define it", m[1])
		}
	}
}

func TestOpenAPISpec_OperationIDsAreUnique(t *testing.T) {
	seen := map[string]string{}
	for path, ops := range buildOpenAPISpec("en").Paths {
		for method, op := range ops {
			route := method + " " + path
			if other, ok := seen[op.OperationID]; ok {
				t.Errorf("%s and %s share the operation id %s", route, other, op.OperationID)
			}
			seen[op.OperationID] = route
		}
	}
}

func TestOpenAPISpec_AssistantAndCredentialSchemasMatchTheAnswers(t *testing.T) {
	schemas := buildOpenAPISpec("en").Components.Schemas
	for name, v := range map[string]any{
		schemaAssistant:            assistantView{},
		schemaAssistantRecipient:   recipientView{},
		schemaAssistantConfig:      assistant.Config{},
		schemaAssistantEvent:       assistant.Event{},
		schemaAssistantSettings:    assistantSettingsBody{},
		schemaAssistantWake:        assistant.Wake{},
		schemaAssistantTalk:        assistantTalk{},
		schemaAssistantTalkMessage: talkMessage{},
		schemaAssistantTalkAction:  talkAction{},
		schemaAssistantChat:        assistantChatView{},
		schemaAssistantGoal:        goalView{},
		schemaAssistantGoalTask:    goalTaskView{},
		schemaAssistantGoalRequest: goalBody{},
		schemaKey:                  credentials.Credential{},
		schemaKeyDetail:            credentialView{},
		schemaKeyRequest:           credentialReq{},
		schemaKeyGrant:             credentials.Grant{},
		schemaKeyTool:              credentials.ToolAvailability{},
		schemaKeyToolPolicy:        credentials.ToolPolicy{},
		schemaKeyVerdict:           credentials.Decision{},
		schemaKeyDecision:          decisionView{},
		schemaOAuthServer:          oauthServerView{},
		schemaOAuthStart:           oauthStartReq{},
	} {
		var documented []string
		for field := range schemas[name].Properties {
			documented = append(documented, field)
		}
		slices.Sort(documented)
		if want := jsonFieldNames(reflect.TypeOf(v)); !slices.Equal(documented, want) {
			t.Errorf("schema %s has the fields %v, %T has %v", name, documented, v, want)
		}
	}
}

func jsonFieldNames(typ reflect.Type) []string {
	if typ.Kind() == reflect.Pointer {
		typ = typ.Elem()
	}
	var out []string
	for i := range typ.NumField() {
		f := typ.Field(i)
		name, _, _ := strings.Cut(f.Tag.Get("json"), ",")
		switch {
		case f.Anonymous && name == "":
			out = append(out, jsonFieldNames(f.Type)...)
		case name != "" && name != "-":
			out = append(out, name)
		}
	}
	slices.Sort(out)
	return slices.Compact(out)
}
