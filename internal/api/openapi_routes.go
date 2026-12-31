package api

import (
	"maps"
	"net/http"
	"strings"

	"github.com/MisterDonnuts/thulu/internal/auth"
)

type openAPIRoute struct {
	method, path string
	role         auth.Role
	personOnly   bool
	op           openAPIOperation
}

func (l openAPILocale) routes(tag string, routes []openAPIRoute) map[string]openAPIPath {
	out := map[string]openAPIPath{}
	for i := range routes {
		r := &routes[i]
		op := r.op
		op.Tags = []string{tag}
		access := l.msg("api.openapi.access.public")
		if r.role != "" {
			op.MinRole = r.role
			op.Security = []map[string][]string{{"BearerAuth": {}}, {"ApiKeyAuth": {}}}
			access = l.msg("api.openapi.access.person", "role", r.role)
			if !r.personOnly {
				op.Permission = auth.PermissionForRequest(r.method, r.path)
				access = l.msg("api.openapi.access.role", "role", r.role, "permission", op.Permission)
			}
		}
		op.Description = strings.TrimSpace(op.Description + " " + access)
		if out[r.path] == nil {
			out[r.path] = openAPIPath{}
		}
		out[r.path][strings.ToLower(r.method)] = op
	}
	return out
}

func apiText(desc string) openAPISchema { return openAPISchema{Type: "string", Description: desc} }

func apiEnum(desc string, values ...string) openAPISchema {
	return openAPISchema{Type: "string", Description: desc, Enum: values}
}

func apiTime(desc string) openAPISchema {
	return openAPISchema{Type: "string", Format: "date-time", Description: desc}
}

func apiInt(desc string) openAPISchema  { return openAPISchema{Type: "integer", Description: desc} }
func apiBool(desc string) openAPISchema { return openAPISchema{Type: "boolean", Description: desc} }

func apiRef(name string) openAPISchema {
	return openAPISchema{Ref: "#/components/schemas/" + name}
}

func apiList(desc string, item openAPISchema) openAPISchema {
	return openAPISchema{Type: "array", Description: desc, Items: &item}
}

func apiObject(props map[string]openAPISchema, required ...string) openAPISchema {
	return openAPISchema{Type: "object", Properties: props, Required: required}
}

func apiExtend(base openAPISchema, props map[string]openAPISchema) openAPISchema {
	all := maps.Clone(base.Properties)
	maps.Copy(all, props)
	return apiObject(all)
}

func apiQuery(name, desc, typ string) openAPIParameter {
	return openAPIParameter{Name: name, In: "query", Description: desc, Schema: openAPISchema{Type: typ}}
}

func apiPathParam(name, desc string) openAPIParameter {
	return openAPIParameter{Name: name, In: "path", Required: true, Description: desc, Schema: openAPISchema{Type: "string"}}
}

func apiJSON(schema openAPISchema) map[string]openAPIContent {
	return map[string]openAPIContent{"application/json": {Schema: schema}}
}

func apiBody(schema openAPISchema) *openAPIRequestBody {
	return &openAPIRequestBody{Required: true, Content: apiJSON(schema)}
}

func apiOK(schema openAPISchema) openAPIResponse {
	return openAPIResponse{Description: http.StatusText(http.StatusOK), Content: apiJSON(schema)}
}

func apiResponses(shared, own map[string]openAPIResponse) map[string]openAPIResponse {
	out := maps.Clone(shared)
	maps.Copy(out, own)
	return out
}
