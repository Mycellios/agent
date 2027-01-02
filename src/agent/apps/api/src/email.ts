import type { TransactionalEmailProvider } from "@mycellios/adapter-kit";
import { ResendEmailProvider, SmtpEmailProvider } from "@mycellios/adapters";
import type { AppEnv } from "./env.js";

export function configuredEmailProvider(
  env: Pick<AppEnv, "emailProvider" | "emailApiKey" | "emailFrom" | "smtpUrl">,
): TransactionalEmailProvider | undefined {
  // Preserve existing SMTP deployments when no provider is selected explicitly.
  const provider = env.emailProvider ?? (env.smtpUrl ? "smtp" : "none");
  switch (provider) {
    case "none":
      return undefined;
    case "smtp":
      return new SmtpEmailProvider({ url: env.smtpUrl ?? "", from: env.emailFrom ?? "" });
    case "resend":
      return new ResendEmailProvider({ apiKey: env.emailApiKey ?? "", from: env.emailFrom ?? "" });
    default:
      throw new Error("EMAIL_PROVIDER must be none, smtp, or resend");
  }
}

/** This transport is passed only to the central privacy request handler. */
export function configuredPrivacyEmail(
  env: Pick<AppEnv, "privacySmtpUrl" | "privacyEmailFrom" | "privacyContact">,
): TransactionalEmailProvider | undefined {
  if (!env.privacySmtpUrl && !env.privacyEmailFrom) return undefined;
  if (!env.privacySmtpUrl || !env.privacyEmailFrom || !env.privacyContact)
    throw new Error("Privacy SMTP requires a server, sender and privacy contact");
  return new SmtpEmailProvider({ url: env.privacySmtpUrl, from: env.privacyEmailFrom });
}
