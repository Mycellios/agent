import { describe, expect, it } from "vitest";
import { configuredEmailProvider, configuredPrivacyEmail } from "./email.js";

const smtp = { smtpUrl: "smtps://smtp.example.test", emailFrom: "hello@example.test" };

describe("configuredEmailProvider", () => {
  it("keeps email optional and existing SMTP configurations working", () => {
    expect(configuredEmailProvider({ smtpUrl: undefined, emailFrom: undefined })).toBeUndefined();
    expect(configuredEmailProvider(smtp)?.describe().id).toBe("smtp");
    expect(configuredEmailProvider({ ...smtp, emailProvider: "none" })).toBeUndefined();
  });

  it("selects the Resend API explicitly even with old SMTP settings present", () => {
    expect(
      configuredEmailProvider({
        ...smtp,
        emailProvider: "resend",
        emailApiKey: "fake-key",
      })?.describe().id,
    ).toBe("resend");
  });

  it("rejects unknown or incomplete configurations instead of disabling recovery silently", () => {
    expect(() => configuredEmailProvider({ ...smtp, emailProvider: "typo" })).toThrow(
      "EMAIL_PROVIDER",
    );
    expect(() => configuredEmailProvider({ ...smtp, emailProvider: "resend" })).toThrow(
      "EMAIL_API_KEY",
    );
    expect(() =>
      configuredEmailProvider({ smtpUrl: undefined, emailFrom: undefined, emailProvider: "smtp" }),
    ).toThrow("SMTP_URL");
  });
});

it("does not enable general mail from privacy settings", () => {
  const env = {
    smtpUrl: undefined,
    emailFrom: undefined,
    privacySmtpUrl: smtp.smtpUrl,
    privacyEmailFrom: smtp.emailFrom,
    privacyContact: "privacy@example.test",
  };
  expect(configuredEmailProvider(env)).toBeUndefined();
  expect(configuredPrivacyEmail(env)?.describe().id).toBe("smtp");
  expect(() => configuredPrivacyEmail({ ...env, privacyContact: undefined })).toThrow(
    "Privacy SMTP",
  );
  expect(configuredPrivacyEmail({})).toBeUndefined();
});
