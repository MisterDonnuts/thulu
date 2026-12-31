import { readDraft, saveDraft } from "../drafts";

const keyOf = (chatID: string) => `chat.${chatID || "new"}`;

export class ChatDraft {
  private key: string;
  private last: string;

  constructor(chatID: string) {
    this.key = keyOf(chatID);
    this.last = readDraft(this.key);
  }

  get text(): string {
    return this.last;
  }

  save(text: string): void {
    if (text.trim() || readDraft(this.key) === this.last) saveDraft(this.key, text);
    this.last = text;
  }

  moveTo(chatID: string): void {
    const text = this.last;
    this.save("");
    this.key = keyOf(chatID);
    this.save(text);
  }
}
