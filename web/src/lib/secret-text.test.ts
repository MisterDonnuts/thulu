import { describe, expect, it } from "vitest";
import { looksSecret, namesSecret } from "./secret-text";

describe("looksSecret", () => {
  it.each([
    `use ${"sk-"}ant-api03-${"x".repeat(24)}`,
    `${"ghp"}_${"a1".repeat(18)}`,
    `${"AKIA"}${"Z".repeat(16)}`,
    `-----BEGIN ${"RSA"} PRIVATE KEY-----`,
    "postgres://app:letmein@db.example.com/shop",
    "The password is example99x",
    "contraseña: ejemplo2026",
    "API_KEY=abc12345",
  ])("sees a secret in %s", (text) => {
    expect(looksSecret(text)).toBe(true);
  });

  it.each([
    "",
    "Reset the password page, please",
    "The token: it expires too soon",
    "password: at least 8 characters",
    "see https://example.com:8080/a@b",
    "Run the sk-learn job again",
  ])("leaves ordinary text alone: %s", (text) => {
    expect(looksSecret(text)).toBe(false);
  });
});

describe("namesSecret", () => {
  it("knows a question that asks for one, in both languages", () => {
    expect(namesSecret("What is the staging password?")).toBe(true);
    expect(namesSecret("Pasame la contraseña de staging")).toBe(true);
    expect(namesSecret("Which API key should I use?")).toBe(true);
    expect(namesSecret("Which cache layer?")).toBe(false);
    expect(namesSecret("Is the secretary notified?")).toBe(false);
  });
});
