package api

import (
	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/credentials"
	"github.com/MisterDonnuts/thulu/internal/mcpoauth"
)

const (
	schemaKey           = "Credential" //i18n:ignore OpenAPI schema name, an identifier
	schemaKeyDetail     = "CredentialDetail"
	schemaKeyRequest    = "CredentialRequest"
	schemaKeyGrant      = "CredentialGrant"
	schemaKeyTool       = "CredentialTool"
	schemaKeyToolPolicy = "CredentialToolPolicy"
	schemaKeyVerdict    = "CredentialVerdict"
	schemaKeyDecision   = "CredentialDecision"
	schemaOAuthServer   = "OAuthServer"
	schemaOAuthStart    = "OAuthStartRequest"
)

func (l openAPILocale) credentialPaths(pageParams []openAPIParameter) map[string]openAPIPath {
	tag := l.msg("api.openapi.tags.credentials")
	routes := append(l.credentialRoutes(pageParams), l.credentialOneRoutes()...)
	return l.routes(tag, append(routes, l.credentialOAuthRoutes()...))
}

func (l openAPILocale) credentialShared() map[string]openAPIResponse {
	return map[string]openAPIResponse{"503": {Description: l.msg("api.openapi.responses.credentials_unavailable")}}
}

func (l openAPILocale) credentialRoutes(pageParams []openAPIParameter) []openAPIRoute {
	shared := l.credentialShared()
	return []openAPIRoute{
		{method: "GET", path: "/credentials", role: auth.RoleAdmin, op: openAPIOperation{
			OperationID: "listCredentials", Summary: l.msg("api.openapi.ops.list_credentials.summary"),
			Description: l.msg("api.openapi.ops.list_credentials.description"),
			Responses: apiResponses(shared, map[string]openAPIResponse{"200": apiOK(apiObject(map[string]openAPISchema{
				"credentials": apiList("", apiRef(schemaKey)),
			}))}),
		}},
		{method: "POST", path: "/credentials", role: auth.RoleAdmin, op: openAPIOperation{
			OperationID: "createCredential", Summary: l.msg("api.openapi.ops.create_credential.summary"),
			Description: l.msg("api.openapi.ops.create_credential.description"),
			RequestBody: apiBody(apiRef(schemaKeyRequest)),
			Responses: apiResponses(shared, map[string]openAPIResponse{
				"200": apiOK(apiRef(schemaKeyDetail)),
				"400": {Description: l.msg("api.openapi.ops.create_credential.responses.invalid")},
				"409": {Description: l.msg("api.openapi.responses.credential_name_taken")},
			}),
		}},
		{method: "GET", path: "/credentials/decisions", role: auth.RoleAdmin, op: openAPIOperation{
			OperationID: "listCredentialDecisions", Summary: l.msg("api.openapi.ops.list_credential_decisions.summary"),
			Description: l.msg("api.openapi.ops.list_credential_decisions.description"),
			Parameters: append([]openAPIParameter{
				apiQuery("refused", l.msg("api.openapi.ops.list_credential_decisions.refused"), "boolean"),
			}, pageParams...),
			Responses: apiResponses(shared, map[string]openAPIResponse{
				"200": apiOK(apiObject(map[string]openAPISchema{"decisions": apiList("", apiRef(schemaKeyDecision))})),
				"400": {Description: l.msg("api.openapi.responses.bad_cursor")},
			}),
		}},
	}
}

func (l openAPILocale) credentialOneRoutes() []openAPIRoute {
	id := []openAPIParameter{apiPathParam("id", l.msg("api.openapi.params.credential"))}
	shared := apiResponses(l.credentialShared(), map[string]openAPIResponse{
		"200": apiOK(apiRef(schemaKeyDetail)),
		"404": {Description: l.msg("api.openapi.responses.credential_not_found")},
	})
	return []openAPIRoute{
		{method: "GET", path: "/credentials/{id}", role: auth.RoleAdmin, op: openAPIOperation{
			OperationID: "getCredential", Summary: l.msg("api.openapi.ops.get_credential.summary"),
			Parameters: id, Responses: shared,
		}},
		{method: "PATCH", path: "/credentials/{id}", role: auth.RoleAdmin, op: openAPIOperation{
			OperationID: "updateCredential", Summary: l.msg("api.openapi.ops.update_credential.summary"),
			Description: l.msg("api.openapi.ops.update_credential.description"),
			Parameters:  id,
			RequestBody: apiBody(apiObject(map[string]openAPISchema{
				"name":    apiText(l.msg("api.openapi.ops.update_credential.name")),
				"kind":    apiText(l.msg("api.openapi.ops.update_credential.kind")),
				"payload": l.credentialPayload(),
			})),
			Responses: apiResponses(shared, map[string]openAPIResponse{
				"400": {Description: l.msg("api.openapi.ops.update_credential.responses.invalid")},
				"409": {Description: l.msg("api.openapi.responses.credential_name_taken")},
			}),
		}},
		{method: "DELETE", path: "/credentials/{id}", role: auth.RoleAdmin, op: openAPIOperation{
			OperationID: "deleteCredential", Summary: l.msg("api.openapi.ops.delete_credential.summary"),
			Parameters: id,
			Responses: apiResponses(shared, map[string]openAPIResponse{
				"200": apiOK(apiObject(map[string]openAPISchema{"ok": apiBool("")})),
			}),
		}},
		{method: "POST", path: "/credentials/{id}/validate", role: auth.RoleAdmin, op: openAPIOperation{
			OperationID: "validateCredential", Summary: l.msg("api.openapi.ops.validate_credential.summary"),
			Description: l.msg("api.openapi.ops.validate_credential.description"),
			Parameters:  id, Responses: shared,
		}},
		{method: "PUT", path: "/credentials/{id}/disabled", role: auth.RoleAdmin, op: openAPIOperation{
			OperationID: "setCredentialDisabled", Summary: l.msg("api.openapi.ops.set_credential_disabled.summary"),
			Description: l.msg("api.openapi.ops.set_credential_disabled.description"),
			Parameters:  id,
			RequestBody: apiBody(apiObject(map[string]openAPISchema{"disabled": apiBool("")}, "disabled")),
			Responses: apiResponses(shared, map[string]openAPIResponse{
				"400": {Description: l.msg("api.openapi.responses.bad_body")},
			}),
		}},
		{method: "PUT", path: "/credentials/{id}/grants", role: auth.RoleAdmin, op: openAPIOperation{
			OperationID: "setCredentialGrants", Summary: l.msg("api.openapi.ops.set_credential_grants.summary"),
			Description: l.msg("api.openapi.ops.set_credential_grants.description"),
			Parameters:  id,
			RequestBody: apiBody(apiObject(map[string]openAPISchema{"grants": apiList("", apiRef(schemaKeyGrant))}, "grants")),
			Responses: apiResponses(shared, map[string]openAPIResponse{
				"400": {Description: l.msg("api.openapi.ops.set_credential_grants.responses.invalid")},
			}),
		}},
		{method: "PUT", path: "/credentials/{id}/tools", role: auth.RoleAdmin, op: openAPIOperation{
			OperationID: "setCredentialTools", Summary: l.msg("api.openapi.ops.set_credential_tools.summary"),
			Description: l.msg("api.openapi.ops.set_credential_tools.description"),
			Parameters:  id,
			RequestBody: apiBody(apiObject(map[string]openAPISchema{"tools": apiList("", apiRef(schemaKeyToolPolicy))}, "tools")),
			Responses: apiResponses(shared, map[string]openAPIResponse{
				"400": {Description: l.msg("api.openapi.ops.set_credential_tools.responses.invalid")},
			}),
		}},
		{method: "POST", path: "/credentials/{id}/oauth/disconnect", role: auth.RoleAdmin, op: openAPIOperation{
			OperationID: "disconnectCredentialOAuth", Summary: l.msg("api.openapi.ops.disconnect_credential_oauth.summary"),
			Description: l.msg("api.openapi.ops.disconnect_credential_oauth.description"),
			Parameters:  id,
			Responses: apiResponses(shared, map[string]openAPIResponse{
				"400": {Description: l.msg("api.openapi.ops.disconnect_credential_oauth.responses.not_oauth")},
				"503": {Description: l.msg("api.openapi.responses.oauth_unavailable")},
			}),
		}},
	}
}

func (l openAPILocale) credentialOAuthRoutes() []openAPIRoute {
	unavailable := map[string]openAPIResponse{"503": {Description: l.msg("api.openapi.responses.oauth_unavailable")}}
	redirectURI := apiText(l.msg("api.openapi.ops.list_oauth_servers.redirect_uri"))
	return []openAPIRoute{
		{method: "GET", path: "/credentials/oauth/servers", role: auth.RoleAdmin, op: openAPIOperation{
			OperationID: "listOAuthServers", Summary: l.msg("api.openapi.ops.list_oauth_servers.summary"),
			Responses: apiResponses(unavailable, map[string]openAPIResponse{"200": apiOK(apiObject(map[string]openAPISchema{
				"servers":             apiList("", apiRef(schemaOAuthServer)),
				"redirect_uri":        redirectURI,
				"client_metadata_url": apiText(l.msg("api.openapi.ops.list_oauth_servers.client_metadata_url")),
			}))}),
		}},
		{method: "POST", path: "/credentials/oauth/start", role: auth.RoleAdmin, op: openAPIOperation{
			OperationID: "startOAuth", Summary: l.msg("api.openapi.ops.start_oauth.summary"),
			Description: l.msg("api.openapi.ops.start_oauth.description", "minutes", int(mcpoauth.FlowTTL.Minutes())),
			RequestBody: apiBody(apiRef(schemaOAuthStart)),
			Responses: apiResponses(unavailable, map[string]openAPIResponse{
				"200": apiOK(apiObject(map[string]openAPISchema{
					"authorize_url": apiText(l.msg("api.openapi.ops.start_oauth.authorize_url")),
					"registration": apiEnum(l.msg("api.openapi.ops.start_oauth.registration"),
						mcpoauth.RegistrationManual, mcpoauth.RegistrationDCR, mcpoauth.RegistrationCIMD),
					"redirect_uri": redirectURI,
				})),
				"400": {Description: l.msg("api.openapi.ops.start_oauth.responses.invalid")},
				"404": {Description: l.msg("api.openapi.ops.start_oauth.responses.unknown_server")},
				"409": {Description: l.msg("api.openapi.responses.credential_name_taken")},
			}),
		}},
		{method: "GET", path: mcpOAuthCallbackPath, op: openAPIOperation{
			OperationID: "oauthCallback", Summary: l.msg("api.openapi.ops.oauth_callback.summary"),
			Description: l.msg("api.openapi.ops.oauth_callback.description"),
			Parameters: []openAPIParameter{
				apiQuery("state", l.msg("api.openapi.ops.oauth_callback.state"), "string"),
				apiQuery("code", l.msg("api.openapi.ops.oauth_callback.code"), "string"),
				apiQuery("error", l.msg("api.openapi.ops.oauth_callback.error"), "string"),
				apiQuery("error_description", "", "string"),
			},
			Responses: map[string]openAPIResponse{"302": {Description: l.msg("api.openapi.ops.oauth_callback.responses.redirect")}},
		}},
		{method: "GET", path: mcpOAuthClientPath, op: openAPIOperation{
			OperationID: "oauthClientMetadata", Summary: l.msg("api.openapi.ops.oauth_client_metadata.summary"),
			Description: l.msg("api.openapi.ops.oauth_client_metadata.description"),
			Responses: map[string]openAPIResponse{
				"200": apiOK(apiObject(map[string]openAPISchema{
					"client_id":                  apiText(l.msg("api.openapi.ops.oauth_client_metadata.client_id")),
					"client_name":                apiText(""),
					"client_uri":                 apiText(""),
					"redirect_uris":              apiList("", apiText("")),
					"grant_types":                apiList("", apiText("")),
					"response_types":             apiList("", apiText("")),
					"token_endpoint_auth_method": apiText(""),
				})),
				"404": {Description: l.msg("api.openapi.ops.oauth_client_metadata.responses.https_only")},
			},
		}},
	}
}

func (l openAPILocale) credentialPayload() openAPISchema {
	return openAPISchema{Type: "object", Description: l.msg("api.openapi.schemas.credential.payload"),
		AdditionalProperties: &openAPISchema{Type: "string"}}
}

func (l openAPILocale) credentialSchemas() map[string]openAPISchema {
	credential := l.credentialSchema()
	grants := apiList(l.msg("api.openapi.schemas.credential.grants"), apiRef(schemaKeyGrant))
	return map[string]openAPISchema{
		schemaKey: credential,
		schemaKeyDetail: apiExtend(credential, map[string]openAPISchema{
			"tools": apiList(l.msg("api.openapi.schemas.credential.tools"), apiRef(schemaKeyTool)),
		}),
		schemaKeyRequest: apiObject(map[string]openAPISchema{
			"name":     apiText(l.msg("api.openapi.schemas.credential.name")),
			"provider": apiText(l.msg("api.openapi.schemas.credential.provider")),
			"kind":     apiText(l.msg("api.openapi.schemas.credential.kind")),
			"payload":  l.credentialPayload(),
			"grants":   grants,
		}, "name", "provider", "kind", "payload"),
		schemaKeyGrant: apiObject(map[string]openAPISchema{
			"subject_type": apiEnum("", string(credentials.SubjectProject), string(credentials.SubjectEnvironment),
				string(credentials.SubjectWorkspace)),
			"subject_id": apiText(l.msg("api.openapi.schemas.credential.subject_id")),
		}, "subject_type"),
		schemaKeyTool: apiObject(map[string]openAPISchema{
			"server":   apiText(l.msg("api.openapi.schemas.credential.server")),
			"tool":     apiText(""),
			"summary":  apiText(""),
			"requires": apiList(l.msg("api.openapi.schemas.credential.requires"), apiText("")),
			"decision": apiRef(schemaKeyVerdict),
		}),
		schemaKeyToolPolicy: apiObject(map[string]openAPISchema{
			"server":  apiText(l.msg("api.openapi.schemas.credential.server")),
			"tool":    apiText(""),
			"enabled": apiBool(""),
		}, "server", "tool", "enabled"),
		schemaKeyVerdict: apiObject(map[string]openAPISchema{
			"allowed":       apiBool(""),
			"reason":        credentialReasonSchema(),
			"detail":        apiText(l.msg("api.openapi.schemas.credential.detail")),
			"credential_id": apiText(""),
			"provider":      apiText(""),
			"missing":       apiList(l.msg("api.openapi.schemas.credential.missing"), apiText("")),
		}),
		schemaKeyDecision: apiObject(map[string]openAPISchema{
			"id":            apiText(""),
			"workspace_id":  apiText(""),
			"credential_id": apiText(""),
			"task_id":       apiText(""),
			"agent":         apiText(""),
			"stage":         apiText(""),
			"server":        apiText(l.msg("api.openapi.schemas.credential.server")),
			"tool":          apiText(""),
			"allowed":       apiBool(""),
			"reason":        credentialReasonSchema(),
			"created_at":    apiTime(""),
			"task_title":    apiText(l.msg("api.openapi.schemas.credential.task_title")),
			"stage_label":   apiText(""),
			"task_board_id": apiText(""),
		}),
		schemaOAuthServer: apiObject(map[string]openAPISchema{
			"name":           apiText(""),
			"transport":      apiText(""),
			"credential_ref": apiText(l.msg("api.openapi.schemas.oauth.credential_ref")),
			"url":            apiText(l.msg("api.openapi.schemas.oauth.url")),
			"credential":     apiRef(schemaKey),
		}),
		schemaOAuthStart: apiObject(map[string]openAPISchema{
			"server":        apiText(l.msg("api.openapi.schemas.oauth.server")),
			"credential_id": apiText(l.msg("api.openapi.schemas.oauth.credential_id")),
			"client_id":     apiText(l.msg("api.openapi.schemas.oauth.client_id")),
			"client_secret": apiText(""),
			"scope":         apiText(l.msg("api.openapi.schemas.oauth.scope")),
			"grants":        grants,
			"return":        apiEnum(l.msg("api.openapi.schemas.oauth.return"), "credentials", "mcps"),
		}),
	}
}

func (l openAPILocale) credentialSchema() openAPISchema {
	return apiObject(map[string]openAPISchema{
		"id":           apiText(""),
		"workspace_id": apiText(""),
		"name":         apiText(l.msg("api.openapi.schemas.credential.name")),
		"provider":     apiText(l.msg("api.openapi.schemas.credential.provider")),
		"kind":         apiText(l.msg("api.openapi.schemas.credential.kind")),
		"hint":         apiText(l.msg("api.openapi.schemas.credential.hint")),
		"identity":     apiText(l.msg("api.openapi.schemas.credential.identity")),
		"state": apiEnum(l.msg("api.openapi.schemas.credential.state"),
			string(credentials.StateUnknown), string(credentials.StateValid), string(credentials.StateExpiring),
			string(credentials.StateExpired), string(credentials.StateInvalid)),
		"capabilities":     apiList(l.msg("api.openapi.schemas.credential.capabilities"), apiText("")),
		"introspect_error": apiText(l.msg("api.openapi.schemas.credential.introspect_error")),
		"validated_at":     apiTime(""),
		"expires_at":       apiTime(""),
		"disabled":         apiBool(l.msg("api.openapi.schemas.credential.disabled")),
		"grants":           apiList(l.msg("api.openapi.schemas.credential.grants"), apiRef(schemaKeyGrant)),
		"created_at":       apiTime(""),
		"updated_at":       apiTime(""),
		"created_by":       apiText(""),
	})
}

func credentialReasonSchema() openAPISchema {
	return apiEnum("",
		string(credentials.ReasonOK), string(credentials.ReasonNoCredentialNeeded), string(credentials.ReasonNoCredential),
		string(credentials.ReasonAmbiguous), string(credentials.ReasonProviderUnsupported), string(credentials.ReasonDisabled),
		string(credentials.ReasonExpired), string(credentials.ReasonInvalid), string(credentials.ReasonPolicyDisabled),
		string(credentials.ReasonMissingCapability), string(credentials.ReasonStageBlocked), string(credentials.ReasonHeaderMismatch))
}
