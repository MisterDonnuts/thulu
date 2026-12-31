package types

import "testing"

func TestChatOnlyKindsStayOutOfMentionsAndPickers(t *testing.T) {
	chatStages := []Stage{StageChat}
	cases := []struct {
		at                      AgentType
		chats, mentions, byChat bool
	}{
		{AgentType{Name: "dev", ValidStages: chatStages}, true, true, true},
		{AgentType{Name: "helper", Kind: AgentKindAssistant, ValidStages: chatStages}, true, false, false},
		{AgentType{Name: "curator", Kind: AgentKindCurator, ValidStages: chatStages}, false, false, false},
	}
	for _, c := range cases {
		if got := c.at.OpensChats(); got != c.chats {
			t.Errorf("%s OpensChats = %v, want %v", c.at.Name, got, c.chats)
		}
		if got := c.at.AnswersMentions(); got != c.mentions {
			t.Errorf("%s AnswersMentions = %v, want %v", c.at.Name, got, c.mentions)
		}
		if got := c.at.AnswersMentionsByChat(); got != c.byChat {
			t.Errorf("%s AnswersMentionsByChat = %v, want %v", c.at.Name, got, c.byChat)
		}
	}
	if !ChatOnlyKind(AgentKindCurator) || !ChatOnlyKind(AgentKindAssistant) || ChatOnlyKind(AgentKindTester) || ChatOnlyKind("") {
		t.Error("ChatOnlyKind: only the assistant and the curator run only in chats")
	}
}
