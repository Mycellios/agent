import { useLingui } from "@lingui/react/macro";
import { Button, Input } from "@mycellios/ui-web";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { mountTurnstile } from "../../../../../../contracts/browser-turnstile.mjs";
import { SettingsRow } from "../../components/SettingsRows";
import {
  canRegisterPasskey, loadAuthConfig, prepareSettingsPasskey, sendEnrollmentCode, verifyEnrollmentCode,
  type EnrollmentIdentity, type PublicAuthConfig,
} from "../../hosted-login/auth";
import { useSpaceRpc } from "../../lib/space-rpc";

export function PasskeyEnrollmentRow({ identity, accountId }: { identity: EnrollmentIdentity; accountId: string }) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const [phase, setPhase] = useState<"idle" | "send" | "code" | "confirm" | "done">("idle");
  const [busy, setBusy] = useState(false);
  const [config, setConfig] = useState<PublicAuthConfig>();
  const [error, setError] = useState("");
  const [captcha, setCaptcha] = useState("");
  const [challenge, setChallenge] = useState(0);
  const [code, setCode] = useState("");
  const widget = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const attempt = useRef<AbortController | null>(null);
  const finishRegistration = useRef<(() => Promise<void>) | null>(null);
  useLayoutEffect(() => () => { attempt.current?.abort(); finishRegistration.current = null; }, []);
  useEffect(() => {
    if (phase === "code") input.current?.focus();
    if (phase === "confirm") confirm.current?.focus();
  }, [phase]);

  const siteKey = config?.turnstileSiteKey;
  const verificationError = t`Verification failed. Try again.`;
  useEffect(() => {
    if (phase !== "send" || !widget.current || !siteKey) return;
    setCaptcha("");
    return mountTurnstile(widget.current, siteKey, setCaptcha, () => {
      setCaptcha("");
      setError(verificationError);
    }, { size: "flexible" });
  }, [phase, siteKey, challenge, verificationError]);

  function reset() {
    attempt.current?.abort();
    attempt.current = null;
    finishRegistration.current = null;
    setBusy(false); setCaptcha(""); setCode(""); setError(""); setConfig(undefined); setPhase("idle");
    window.setTimeout(() => trigger.current?.focus(), 0);
  }

  async function advance() {
    if (busy) return;
    const controller = attempt.current ?? new AbortController();
    attempt.current = controller;
    const { signal } = controller;
    const checkAccount = async () => {
      const { passkeyEnrollment } = await rpc.mycelliosIdentities.list({ expectedUserId: accountId }, { signal });
      signal.throwIfAborted();
      if (passkeyEnrollment?.subject !== identity.subject || passkeyEnrollment.email !== identity.email) throw new Error("Sign-in changed");
    };
    let codeAccepted = false;
    let codeConsumed = false;
    setBusy(true); setError("");
    try {
      if (phase === "idle" || phase === "done") {
        const current = await loadAuthConfig();
        signal.throwIfAborted();
        if (!canRegisterPasskey(current) || !current.emailCodeEnabled || !current.turnstileSiteKey) {
          setError(t`Passkey creation is unavailable in this browser or account.`);
          return;
        }
        setConfig(current); setPhase("send");
      } else if (config && phase === "send") {
        await checkAccount();
        await sendEnrollmentCode(config, identity.email, captcha);
        signal.throwIfAborted();
        setCaptcha(""); setPhase("code");
      } else if (config && phase === "code") {
        await checkAccount();
        const verified = await verifyEnrollmentCode(config, identity, code);
        signal.throwIfAborted();
        codeAccepted = true;
        codeConsumed = true;
        const finish = await prepareSettingsPasskey(config, verified, identity, checkAccount, signal);
        signal.throwIfAborted();
        finishRegistration.current = finish;
        setCode(""); setPhase("confirm");
      } else if (config && phase === "confirm" && finishRegistration.current) {
        await finishRegistration.current();
        signal.throwIfAborted();
        finishRegistration.current = null;
        setPhase("done");
        window.setTimeout(() => trigger.current?.focus(), 0);
      }
    } catch {
      if (signal.aborted) return;
      if (phase === "send") { setCaptcha(""); setChallenge(value => value + 1); }
      if (phase === "confirm" || codeAccepted) { finishRegistration.current = null; setCode(""); setPhase("send"); }
      setError(phase === "code" && !codeAccepted ? t`Could not verify the code. Try again.` : t`Could not create the passkey. Try again.`);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  const active = phase !== "idle" && phase !== "done";
  return <SettingsRow label={t`Passkey`} control={!active &&
    <Button ref={trigger} type="button" size="sm" variant="outline" disabled={busy} onClick={() => void advance()}>{t`Create passkey`}</Button>}>
    {active && <form aria-busy={busy} className="mt-2 grid min-w-0 grid-cols-1 gap-2" onSubmit={event => { event.preventDefault(); if (phase !== "send" || captcha) void advance(); }}>
      <p className="break-all text-sm">{identity.email}</p>
      {phase === "send" && <div ref={widget} />}
      {phase === "code" && <label className="grid gap-1 text-sm">{t`Email verification code`}
        <Input ref={input} value={code} autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" required maxLength={6}
          onChange={event => setCode(event.target.value)} />
      </label>}
      <div className="flex flex-wrap gap-2">
        <Button ref={confirm} type="submit" size="sm" disabled={busy || (phase === "send" && !captcha) || (phase === "code" && !/^\d{6}$/.test(code))}>
          {phase === "send" ? t`Send code` : phase === "code" ? t`Verify code` : t`Confirm passkey`}
        </Button>
        {phase === "send" && error && !captcha && <Button type="button" variant="outline" size="sm" disabled={busy}
          onClick={() => { setError(""); setChallenge(value => value + 1); }}>{t`Retry`}</Button>}
        <Button type="button" size="sm" variant="outline" onClick={reset}>{t`Cancel`}</Button>
      </div>
    </form>}
    {phase === "done" && <p role="status" className="text-sm">{t`Passkey created.`}</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </SettingsRow>;
}
