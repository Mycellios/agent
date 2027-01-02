import { t } from "@lingui/core/macro";
import { accountSecuritySchema, legacyAccountSecurity } from "@mycellios/contracts";
import { readBoundedJsonResponse } from "@mycellios/core";
import { appPath } from "./app-path";
import { authErrorText } from "./user-error";

export async function fetchAccountSecurity() {
  const response = await fetch(appPath("/api/auth/account-security"), {
    signal: AbortSignal.timeout(8_000),
  });
  // Electron ships this client independently of the connected API version.
  if (response.status === 404) return legacyAccountSecurity;
  if (!response.ok) throw new Error(t`Could not load sign-in options`);
  try {
    return accountSecuritySchema.parse(await readBoundedJsonResponse<unknown>(response, 64 * 1024));
  } catch {
    throw new Error(t`Could not load sign-in options`);
  }
}

export async function requestAccountDeletionCode() {
  const response = await fetch(appPath("/api/auth/request-account-deletion"), {
    method: "POST",
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) {
    let body: unknown;
    try {
      body = await readBoundedJsonResponse<unknown>(response, 64 * 1024);
    } catch {
      // Gateways may return HTML or an empty body.
    }
    throw new Error(authErrorText(body, t`Could not continue`));
  }
}

export async function requestMycelliosDeletion(): Promise<boolean> {
  try {
    const response = await fetch(appPath("/api/auth/request-mycellios-deletion"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status !== 200) return false;
    const result = await readBoundedJsonResponse<{ success?: boolean }>(response, 2048);
    return result?.success === true;
  } catch {
    return false;
  }
}
