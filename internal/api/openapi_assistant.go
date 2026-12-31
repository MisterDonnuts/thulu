package api

import (
	"slices"

	"github.com/MisterDonnuts/thulu/internal/assistant"
	"github.com/MisterDonnuts/thulu/internal/auth"
	"github.com/MisterDonnuts/thulu/internal/chat"
)

const (
	schemaAssistant            = "Assistant" //i18n:ignore OpenAPI schema name, an identifier
	schemaAssistantRecipient   = "AssistantRecipient"
	schemaAssistantConfig      = "AssistantConfig"
	schemaAssistantEvent       = "AssistantEvent"
	schemaAssistantSettings    = "AssistantSettings"
	schemaAssistantWake        = "AssistantWake"
	schemaAssistantTalk        = "AssistantTalk"
	schemaAssistantTalkMessage = "AssistantTalkMessage"
	schemaAssistantTalkAction  = "AssistantTalkAction"
	schemaAssistantChat        = "AssistantChat"
	schemaAssistantGoal        = "AssistantGoal"
	schemaAssistantGoalTask    = "AssistantGoalTask"
	schemaAssistantGoalRequest = "AssistantGoalRequest"
)

func (l openAPILocale) assistantPaths() map[string]openAPIPath {
	tag := l.msg("api.openapi.tags.assistant")
	return l.routes(tag, slices.Concat(l.assistantRoutes(), l.assistantTalkRoutes(), l.assistantGoalRoutes()))
}

func (l openAPILocale) assistantShared() map[string]openAPIResponse {
	return map[string]openAPIResponse{
		"403": {Description: l.msg("api.openapi.responses.other_workspace")},
		"503": {Description: l.msg("api.openapi.responses.assistant_unavailable")},
	}
}

func (l openAPILocale) assistantOwn() map[string]openAPIResponse {
	return map[string]openAPIResponse{
		"403": {Description: l.msg("api.openapi.responses.assistant_only")},
		"404": {Description: l.msg("api.openapi.responses.assistant_not_configured")},
		"503": {Description: l.msg("api.openapi.responses.assistant_unavailable")},
	}
}

func (l openAPILocale) workspaceParam() openAPIParameter {
	return apiQuery("workspace", l.msg("api.openapi.params.workspace"), "string")
}

func (l openAPILocale) assistantRoutes() []openAPIRoute {
	shared, workspace := l.assistantShared(), l.workspaceParam()
	return []openAPIRoute{
		{method: "GET", path: "/assistant", role: auth.RoleViewer, op: openAPIOperation{
			OperationID: "getAssistant", Summary: l.msg("api.openapi.ops.get_assistant.summary"),
			Parameters: []openAPIParameter{workspace},
			Responses:  apiResponses(shared, map[string]openAPIResponse{"200": apiOK(apiRef(schemaAssistant))}),
		}},
		{method: "PUT", path: "/assistant", role: auth.RoleAdmin, personOnly: true, op: openAPIOperation{
			OperationID: "putAssistant", Summary: l.msg("api.openapi.ops.put_assistant.summary"),
			Description: l.msg("api.openapi.ops.put_assistant.description"),
			Parameters:  []openAPIParameter{workspace},
			RequestBody: apiBody(apiRef(schemaAssistantSettings)),
			Responses: apiResponses(shared, map[string]openAPIResponse{
				"200": apiOK(apiRef(schemaAssistantConfig)),
				"400": {Description: l.msg("api.openapi.ops.put_assistant.responses.invalid")},
				"403": {Description: l.msg("api.openapi.ops.put_assistant.responses.forbidden")},
			}),
		}},
		{method: "GET", path: "/assistant/wakes", role: auth.RoleViewer, op: openAPIOperation{
			OperationID: "listAssistantWakes", Summary: l.msg("api.openapi.ops.list_assistant_wakes.summary"),
			Parameters: []openAPIParameter{
				apiQuery("limit", l.msg("api.openapi.ops.list_assistant_wakes.params.limit"), "integer"),
				apiQuery("before", l.msg("api.openapi.ops.list_assistant_wakes.params.before"), "string"),
				workspace,
			},
			Responses: apiResponses(shared, map[string]openAPIResponse{"200": apiOK(apiObject(map[string]openAPISchema{
				"wakes": apiList("", apiRef(schemaAssistantWake)),
				"more":  apiBool(l.msg("api.openapi.schemas.assistant.wakes_more")),
			}))}),
		}},
		{method: "POST", path: "/assistant/wake", role: auth.RoleAdmin, personOnly: true, op: openAPIOperation{
			OperationID: "wakeAssistant", Summary: l.msg("api.openapi.ops.wake_assistant.summary"),
			Description: l.msg("api.openapi.ops.wake_assistant.description"),
			Parameters:  []openAPIParameter{workspace},
			Responses: apiResponses(shared, map[string]openAPIResponse{
				"200": apiOK(apiRef(schemaAssistantWake)),
				"403": {Description: l.msg("api.openapi.responses.person_only")},
				"404": {Description: l.msg("api.openapi.responses.assistant_not_configured")},
				"409": {Description: l.msg("api.openapi.ops.wake_assistant.responses.busy")},
				"412": {Description: l.msg("api.openapi.ops.wake_assistant.responses.not_ready")},
			}),
		}},
	}
}

func (l openAPILocale) assistantTalkRoutes() []openAPIRoute {
	own := l.assistantOwn()
	return []openAPIRoute{
		{method: "GET", path: "/assistant/notes", role: auth.RoleViewer, op: openAPIOperation{
			OperationID: "getAssistantNotes", Summary: l.msg("api.openapi.ops.get_assistant_notes.summary"),
			Description: l.msg("api.openapi.access.assistant"),
			Responses: apiResponses(own, map[string]openAPIResponse{"200": apiOK(apiObject(map[string]openAPISchema{
				"notes":      apiText(""),
				"updated_at": apiTime(l.msg("api.openapi.ops.get_assistant_notes.updated_at")),
			}))}),
		}},
		{method: "PUT", path: "/assistant/notes", role: auth.RoleDeveloper, op: openAPIOperation{
			OperationID: "putAssistantNotes", Summary: l.msg("api.openapi.ops.put_assistant_notes.summary"),
			Description: l.msg("api.openapi.access.assistant_or_admin"),
			Parameters:  []openAPIParameter{l.workspaceParam()},
			RequestBody: apiBody(apiObject(map[string]openAPISchema{
				"notes": apiText(l.msg("api.openapi.ops.put_assistant_notes.notes", "max", assistant.MaxNotes)),
			}, "notes")),
			Responses: apiResponses(own, map[string]openAPIResponse{
				"204": {Description: l.msg("api.openapi.responses.no_content")},
				"400": {Description: l.msg("api.openapi.ops.put_assistant_notes.responses.too_long")},
				"403": {Description: l.msg("api.openapi.responses.assistant_or_admin")},
			}),
		}},
		{method: "POST", path: "/assistant/wake-at", role: auth.RoleDeveloper, op: openAPIOperation{
			OperationID: "scheduleAssistantWake", Summary: l.msg("api.openapi.ops.schedule_assistant_wake.summary"),
			Description: l.msg("api.openapi.ops.schedule_assistant_wake.description") + " " + l.msg("api.openapi.access.assistant"),
			RequestBody: apiBody(apiObject(map[string]openAPISchema{
				"in_minutes": apiInt(l.msg("api.openapi.ops.schedule_assistant_wake.in_minutes",
					"min", int(assistantMinWake.Minutes()), "max", int(assistantMaxWake.Minutes()))),
				"reason": apiText(l.msg("api.openapi.ops.schedule_assistant_wake.reason")),
			})),
			Responses: apiResponses(own, map[string]openAPIResponse{
				"200": apiOK(apiObject(map[string]openAPISchema{
					"wake_at":           apiTime(""),
					"in_minutes":        apiInt(l.msg("api.openapi.ops.schedule_assistant_wake.in_minutes_used")),
					"even_if_unchanged": apiBool(l.msg("api.openapi.ops.schedule_assistant_wake.even_if_unchanged")),
					"quiet_until":       apiTime(l.msg("api.openapi.ops.schedule_assistant_wake.quiet_until")),
				})),
				"400": {Description: l.msg("api.openapi.responses.bad_body")},
				"409": {Description: l.msg("api.openapi.ops.schedule_assistant_wake.responses.promised")},
			}),
		}},
		{method: "GET", path: "/assistant/messages", role: auth.RoleViewer, op: openAPIOperation{
			OperationID: "listAssistantMessages", Summary: l.msg("api.openapi.ops.list_assistant_messages.summary"),
			Description: l.msg("api.openapi.access.assistant"),
			Parameters: []openAPIParameter{apiQuery("limit", l.msg("api.openapi.ops.list_assistant_messages.limit",
				"default", assistantHistoryDefault, "max", assistantHistoryMax), "integer")},
			Responses: apiResponses(own, map[string]openAPIResponse{"200": apiOK(apiRef(schemaAssistantTalk))}),
		}},
		{method: "POST", path: "/assistant/messages", role: auth.RoleDeveloper, op: openAPIOperation{
			OperationID: "sendAssistantMessage", Summary: l.msg("api.openapi.ops.send_assistant_message.summary"),
			Description: l.msg("api.openapi.access.assistant"),
			RequestBody: apiBody(apiObject(map[string]openAPISchema{
				"text": apiText(l.msg("api.openapi.ops.send_assistant_message.text", "max", maxAssistantMessage)),
			}, "text")),
			Responses: apiResponses(own, map[string]openAPIResponse{
				"200": apiOK(apiObject(map[string]openAPISchema{
					"chat_id":    apiText(""),
					"created":    apiBool(l.msg("api.openapi.ops.send_assistant_message.created")),
					"message_id": apiText(""),
				})),
				"400": {Description: l.msg("api.openapi.ops.send_assistant_message.responses.bad_text")},
				"409": {Description: l.msg("api.openapi.ops.send_assistant_message.responses.quiet_hours")},
				"429": {Description: l.msg("api.openapi.ops.send_assistant_message.responses.message_cap")},
			}),
		}},
		{method: "GET", path: "/assistant/chats", role: auth.RoleViewer, op: openAPIOperation{
			OperationID: "listAssistantChats", Summary: l.msg("api.openapi.ops.list_assistant_chats.summary"),
			Description: l.msg("api.openapi.access.assistant"),
			Responses:   apiResponses(own, map[string]openAPIResponse{"200": apiOK(apiList("", apiRef(schemaAssistantChat)))}),
		}},
	}
}

func (l openAPILocale) assistantGoalRoutes() []openAPIRoute {
	return []openAPIRoute{
		{method: "GET", path: "/assistant/goals", role: auth.RoleViewer, op: openAPIOperation{
			OperationID: "listAssistantGoals", Summary: l.msg("api.openapi.ops.list_assistant_goals.summary"),
			Description: l.msg("api.openapi.ops.list_assistant_goals.description"),
			Parameters: []openAPIParameter{
				{Name: "status", In: "query", Description: l.msg("api.openapi.ops.list_assistant_goals.status"), Schema: goalStatusSchema()},
				l.workspaceParam(),
			},
			Responses: apiResponses(l.assistantShared(), map[string]openAPIResponse{"200": apiOK(apiList("", apiRef(schemaAssistantGoal)))}),
		}},
		{method: "POST", path: "/assistant/goals", role: auth.RoleDeveloper, op: openAPIOperation{
			OperationID: "createAssistantGoal", Summary: l.msg("api.openapi.ops.create_assistant_goal.summary"),
			Description: l.msg("api.openapi.ops.create_assistant_goal.description") + " " + l.msg("api.openapi.access.assistant"),
			RequestBody: apiBody(apiRef(schemaAssistantGoalRequest)),
			Responses: apiResponses(l.assistantOwn(), map[string]openAPIResponse{
				"201": {Description: l.msg("api.openapi.responses.created"), Content: apiJSON(apiRef(schemaAssistantGoal))},
				"400": {Description: l.msg("api.openapi.responses.bad_goal")},
				"409": {Description: l.msg("api.openapi.ops.create_assistant_goal.responses.too_many", "max", assistant.MaxOpenGoals)},
			}),
		}},
		{method: "PATCH", path: "/assistant/goals/{goal}", role: auth.RoleDeveloper, op: openAPIOperation{
			OperationID: "updateAssistantGoal", Summary: l.msg("api.openapi.ops.update_assistant_goal.summary"),
			Description: l.msg("api.openapi.ops.update_assistant_goal.description") + " " + l.msg("api.openapi.access.assistant_or_admin"),
			Parameters:  []openAPIParameter{apiPathParam("goal", l.msg("api.openapi.params.goal")), l.workspaceParam()},
			RequestBody: apiBody(apiRef(schemaAssistantGoalRequest)),
			Responses: apiResponses(l.assistantOwn(), map[string]openAPIResponse{
				"200": apiOK(apiRef(schemaAssistantGoal)),
				"400": {Description: l.msg("api.openapi.responses.bad_goal")},
				"403": {Description: l.msg("api.openapi.responses.assistant_or_admin")},
				"404": {Description: l.msg("api.openapi.ops.update_assistant_goal.responses.not_found")},
			}),
		}},
	}
}

func goalStatusSchema() openAPISchema {
	return apiEnum("", assistant.GoalOpen, assistant.GoalDone, assistant.GoalDropped)
}

func (l openAPILocale) assistantSchemas() map[string]openAPISchema {
	return map[string]openAPISchema{
		schemaAssistant: apiObject(map[string]openAPISchema{
			"agent":            apiText(l.msg("api.openapi.schemas.assistant.agent")),
			"status":           apiEnum(l.msg("api.openapi.schemas.assistant.status"), assistantNoAgent, assistantNoRecipient, assistantReadyStatus),
			"config":           apiRef(schemaAssistantConfig),
			"recipient":        apiRef(schemaAssistantRecipient),
			"log_chat_id":      apiText(l.msg("api.openapi.schemas.assistant.log_chat_id")),
			"wakes":            apiList(l.msg("api.openapi.schemas.assistant.wakes"), apiRef(schemaAssistantWake)),
			"wakes_more":       apiBool(l.msg("api.openapi.schemas.assistant.wakes_more")),
			"started_last_24h": apiInt(l.msg("api.openapi.schemas.assistant.started_last_24h")),
		}),
		schemaAssistantRecipient: apiObject(map[string]openAPISchema{
			"user_id": apiText(""),
			"name":    apiText(""),
			"email":   apiText(""),
			"you":     apiBool(l.msg("api.openapi.schemas.assistant_recipient.you")),
		}),
		schemaAssistantConfig:   l.assistantConfigSchema(),
		schemaAssistantSettings: l.assistantSettingsSchema(),
		schemaAssistantEvent: apiObject(map[string]openAPISchema{
			"kind": apiEnum("", assistantEventQuestion, assistantEventApproval, assistantEventStalled,
				assistantEventGoalTask, assistantEventGoalDone, assistantEventGoalRun, assistantEventDecision),
			"task_id":    apiText(""),
			"task_title": apiText(""),
			"detail":     apiText(""),
			"at":         apiTime(""),
		}),
		schemaAssistantWake: apiObject(map[string]openAPISchema{
			"id":           apiText(""),
			"workspace_id": apiText(""),
			"cause": apiEnum(l.msg("api.openapi.schemas.assistant_wake.cause"),
				assistant.CauseEvents, assistant.CauseRequested, assistant.CauseHeartbeat, assistant.CauseManual),
			"status":     apiEnum("", assistant.WakeStarted, assistant.WakeSkipped, assistant.WakeFailed),
			"detail":     apiText(l.msg("api.openapi.schemas.assistant_wake.detail")),
			"chat_id":    apiText(l.msg("api.openapi.schemas.assistant_wake.chat_id")),
			"events":     apiInt(l.msg("api.openapi.schemas.assistant_wake.events")),
			"created_at": apiTime(""),
		}),
		schemaAssistantTalk: apiExtend(l.awaitingFields(), map[string]openAPISchema{
			"messages": apiList(l.msg("api.openapi.schemas.assistant_talk.messages"), apiRef(schemaAssistantTalkMessage)),
			"actions": apiList(l.msg("api.openapi.schemas.assistant_talk.actions", "max", assistantHistoryActions),
				apiRef(schemaAssistantTalkAction)),
		}),
		schemaAssistantTalkMessage: apiObject(map[string]openAPISchema{
			"from":   apiEnum(l.msg("api.openapi.schemas.assistant_talk.from"), talkFromPerson, talkFromAssistant, talkFromThulu),
			"author": apiText(""),
			"text":   apiText(l.msg("api.openapi.schemas.assistant_talk.text", "max", assistantHistoryText)),
			"at":     apiTime(""),
		}),
		schemaAssistantTalkAction: apiObject(map[string]openAPISchema{
			"id":      apiText(""),
			"summary": apiText(""),
			"status": apiEnum("", string(chat.ActionPending), string(chat.ActionConfirmed),
				string(chat.ActionFailed), string(chat.ActionCanceled)),
			"error":      apiText(l.msg("api.openapi.schemas.assistant_talk.error")),
			"asked_at":   apiTime(""),
			"decided_at": apiTime(""),
		}),
		schemaAssistantChat: apiExtend(l.awaitingFields(), map[string]openAPISchema{
			"id":    apiText(""),
			"topic": apiEnum("", chat.TopicInbox),
			"title": apiText(""),
		}),
		schemaAssistantGoal:        l.assistantGoalSchema(),
		schemaAssistantGoalTask:    l.assistantGoalTaskSchema(),
		schemaAssistantGoalRequest: l.assistantGoalRequestSchema(),
	}
}

func (l openAPILocale) awaitingFields() openAPISchema {
	return apiObject(map[string]openAPISchema{
		"last_agent_message_at":  apiTime(""),
		"last_person_message_at": apiTime(""),
		"awaiting_person":        apiBool(l.msg("api.openapi.schemas.assistant_talk.awaiting_person")),
	})
}

func (l openAPILocale) assistantConfigSchema() openAPISchema {
	return apiObject(map[string]openAPISchema{
		"workspace_id":     apiText(""),
		"recipient_owner":  apiText(l.msg("api.openapi.schemas.assistant_config.recipient_owner")),
		"recipient_name":   apiText(l.msg("api.openapi.schemas.assistant_config.recipient_name")),
		"max_role":         apiEnum(l.msg("api.openapi.schemas.assistant_config.max_role"), "", string(auth.RoleDeveloper)),
		"runs_per_day":     apiInt(l.msg("api.openapi.schemas.assistant_config.runs_per_day")),
		"msgs_per_hour":    apiInt(l.msg("api.openapi.schemas.assistant_config.msgs_per_hour")),
		"answers_per_task": apiInt(l.msg("api.openapi.schemas.assistant_config.answers_per_task")),
		"quiet_start":      apiText(l.msg("api.openapi.schemas.assistant_config.quiet_start")),
		"quiet_end":        apiText(l.msg("api.openapi.schemas.assistant_config.quiet_end")),
		"timezone":         apiText(l.msg("api.openapi.schemas.assistant_config.timezone")),
		"auto_confirm":     apiBool(l.msg("api.openapi.schemas.assistant_config.auto_confirm")),
		"notes":            apiText(l.msg("api.openapi.schemas.assistant_config.notes")),
		"notes_updated_at": apiTime(""),
		"wake_at":          apiTime(l.msg("api.openapi.schemas.assistant_config.wake_at")),
		"wake_reason":      apiText(""),
		"wake_firm":        apiBool(l.msg("api.openapi.schemas.assistant_config.wake_firm")),
		"pending_events":   apiList(l.msg("api.openapi.schemas.assistant_config.pending_events"), apiRef(schemaAssistantEvent)),
		"pending_since":    apiTime(""),
		"dropped_events": apiInt(l.msg("api.openapi.schemas.assistant_config.dropped_events",
			"max", assistant.MaxPendingEvents)),
		"last_wake_at":    apiTime(""),
		"failing_since":   apiTime(l.msg("api.openapi.schemas.assistant_config.failing_since")),
		"failure_noticed": apiBool(l.msg("api.openapi.schemas.assistant_config.failure_noticed")),
		"created_at":      apiTime(""),
		"updated_at":      apiTime(""),
	})
}

func (l openAPILocale) assistantSettingsSchema() openAPISchema {
	limit := func(upTo, byDefault int) openAPISchema {
		return apiInt(l.msg("api.openapi.schemas.assistant_settings.limit", "max", upTo, "default", byDefault))
	}
	return apiObject(map[string]openAPISchema{
		"recipient_user_id": apiText(l.msg("api.openapi.schemas.assistant_settings.recipient_user_id")),
		"max_role":          apiEnum(l.msg("api.openapi.schemas.assistant_config.max_role"), "", string(auth.RoleDeveloper)),
		"runs_per_day":      limit(assistantMaxRunsPerDay, assistant.DefaultRunsPerDay),
		"msgs_per_hour":     limit(assistantMaxMsgsPerHour, assistant.DefaultMsgsPerHour),
		"answers_per_task":  limit(assistantMaxAnswersPerTask, assistant.DefaultAnswersPerTask),
		"quiet_start":       apiText(l.msg("api.openapi.schemas.assistant_config.quiet_start")),
		"quiet_end":         apiText(l.msg("api.openapi.schemas.assistant_config.quiet_end")),
		"timezone":          apiText(l.msg("api.openapi.schemas.assistant_config.timezone")),
		"auto_confirm":      apiBool(l.msg("api.openapi.schemas.assistant_settings.auto_confirm")),
	})
}

func (l openAPILocale) assistantGoalSchema() openAPISchema {
	return apiObject(map[string]openAPISchema{
		"id":           apiText(""),
		"workspace_id": apiText(""),
		"title":        apiText(""),
		"plan":         apiText(l.msg("api.openapi.schemas.assistant_goal.plan")),
		"board_id":     apiText(l.msg("api.openapi.schemas.assistant_goal.board_id")),
		"status":       goalStatusSchema(),
		"summary":      apiText(l.msg("api.openapi.schemas.assistant_goal.summary")),
		"task_ids":     apiList("", apiText("")),
		"created_at":   apiTime(""),
		"updated_at":   apiTime(""),
		"closed_at":    apiTime(l.msg("api.openapi.schemas.assistant_goal.closed_at")),
		"tasks":        apiList(l.msg("api.openapi.schemas.assistant_goal.tasks"), apiRef(schemaAssistantGoalTask)),
		"done":         apiInt(l.msg("api.openapi.schemas.assistant_goal.done")),
		"total":        apiInt(l.msg("api.openapi.schemas.assistant_goal.total")),
		"moving":       apiInt(l.msg("api.openapi.schemas.assistant_goal.moving")),
		"waiting":      apiInt(l.msg("api.openapi.schemas.assistant_goal.waiting")),
	})
}

func (l openAPILocale) assistantGoalTaskSchema() openAPISchema {
	return apiObject(map[string]openAPISchema{
		"id":       apiText(""),
		"title":    apiText(""),
		"board_id": apiText(""),
		"stage":    apiText(""),
		"status":   apiText(l.msg("api.openapi.schemas.assistant_goal.task_status")),
		"done":     apiBool(l.msg("api.openapi.schemas.assistant_goal.task_done")),
	})
}

func (l openAPILocale) assistantGoalRequestSchema() openAPISchema {
	return apiObject(map[string]openAPISchema{
		"title":        apiText(l.msg("api.openapi.schemas.assistant_goal.title_limit")),
		"plan":         apiText(l.msg("api.openapi.schemas.assistant_goal.plan_limit", "max", assistant.MaxPlan)),
		"board_id":     apiText(l.msg("api.openapi.schemas.assistant_goal.board_id")),
		"status":       goalStatusSchema(),
		"summary":      apiText(l.msg("api.openapi.schemas.assistant_goal.summary_limit")),
		"add_task_ids": apiList(l.msg("api.openapi.schemas.assistant_goal.add_task_ids"), apiText("")),
	})
}
