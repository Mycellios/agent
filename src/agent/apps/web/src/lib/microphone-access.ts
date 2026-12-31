import { t } from "@lingui/core/macro";

/** A device being busy or slow is different from the person refusing access. */
export function microphoneAccessDenied(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      "name" in error &&
      (error.name === "NotAllowedError" ||
        error.name === "SecurityError" ||
        error.name === "PermissionDeniedError"),
  );
}

export function microphoneAccessMessage() {
  return t`Could not use the microphone. Check its permission and try again.`;
}
