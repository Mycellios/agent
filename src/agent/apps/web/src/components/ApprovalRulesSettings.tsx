import { Trans, useLingui } from "@lingui/react/macro";
import type {
  ActionApprovalRule,
  ActionAutoReviewSettings,
  ApprovalMode,
  SettingsScope,
} from "@mycellios/contracts";
import { humanizeToolName } from "@mycellios/core";
import { Button, Input, ToggleGroup, ToggleGroupItem } from "@mycellios/ui-web";
import { ORPCError } from "@orpc/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { useSpaceQueries, writeSaved } from "../lib/query";
import { useSpaceRpc } from "../lib/space-rpc";
import { errorText } from "../lib/user-error";
import { SettingsGroup, SettingsRow } from "./SettingsRows";

const segmented = "rounded-lg bg-muted p-1";
const segment = "h-7 px-3 text-[13px] aria-pressed:bg-background aria-pressed:shadow-sm";

/** Approvals for the account, or for the bound Space when it customizes them. */
export function ApprovalRulesSettings({ scope }: { scope: SettingsScope }) {
  const rpc = useSpaceRpc();
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const input = { scope };
  const rulesQuery = useQuery(queries.approvalRules.list.queryOptions({ input }));
  const autoReviewQuery = useQuery(queries.autoReview.get.queryOptions({ input }));
  const rules = rulesQuery.data ?? [];
  const autoReview = autoReviewQuery.data ?? null;
  const loading = rulesQuery.isPending || autoReviewQuery.isPending;
  const loadFailed = rulesQuery.error ?? autoReviewQuery.error;
  const [saving, setSaving] = useState(false);
  const [actionError, setError] = useState<string | null>(null);
  const [toolId, setToolId] = useState("");
  const [invalidToolId, setInvalidToolId] = useState(false);
  const [duplicate, setDuplicate] = useState<{ toolId: string } | null>(null);
  const fieldId = useId();
  const duplicateRuleId = duplicate ? findToolRule(rules, duplicate.toolId)?.id : undefined;
  useEffect(() => {
    if (!duplicateRuleId) return;
    const label = document.getElementById(`${fieldId}-rule-${duplicateRuleId}`);
    label?.scrollIntoView?.({ block: "nearest" });
    label?.focus({ preventScroll: true });
  }, [duplicate, duplicateRuleId, fieldId]);

  const error =
    actionError ?? (loadFailed ? errorText(loadFailed, t`Could not load approval rules`) : null);
  const modes: Array<{ mode: ApprovalMode; label: string }> = [
    { mode: "never", label: t`Never ask` },
    // Auto needs an approval model; it stays listed while chosen so the choice is visible.
    ...(autoReview?.checkerAvailable || autoReview?.mode === "auto"
      ? [{ mode: "auto" as const, label: t`Auto` }]
      : []),
    { mode: "ask", label: t`Ask` },
  ];

  function setRules(update: (current: ActionApprovalRule[]) => ActionApprovalRule[]) {
    return writeSaved(queryClient, queries.approvalRules.list.queryKey({ input }), (current) =>
      update(current ?? []),
    );
  }

  function setAutoReview(next: ActionAutoReviewSettings) {
    return writeSaved(queryClient, queries.autoReview.get.queryKey({ input }), () => next);
  }

  async function save(work: () => Promise<unknown>, failure: string) {
    if (saving) return;
    setSaving(true);
    setError(null);
    setDuplicate(null);
    try {
      await work();
    } catch (err) {
      setError(errorText(err, failure));
    } finally {
      setSaving(false);
    }
  }

  const setMode = (mode: ApprovalMode) =>
    save(
      async () => setAutoReview(await rpc.autoReview.set({ scope, mode })),
      t`Could not save Auto Review`,
    );

  function requireApproval() {
    if (saving || rulesQuery.isPending || rulesQuery.isError) return;
    if (!toolId || toolId.length > 256 || /\s/.test(toolId)) {
      setInvalidToolId(true);
      return;
    }
    if (findToolRule(rules, toolId)) {
      setDuplicate({ toolId });
      return;
    }
    void save(async () => {
      try {
        const saved = await rpc.approvalRules.set({
          scope,
          effect: "require_approval",
          matchKind: "tool",
          matchValue: toolId,
        });
        await setRules((current) => [...current.filter((rule) => rule.id !== saved.id), saved]);
        setToolId("");
      } catch (err) {
        if (!(err instanceof ORPCError && err.code === "CONFLICT")) throw err;
        setDuplicate({ toolId });
        await rulesQuery.refetch();
      }
    }, t`Could not save rule`);
  }

  const setEffect = (rule: ActionApprovalRule, effect: "always_allow" | "deny") =>
    save(async () => {
      if (rule.matchKind === "category") return;
      const saved = await rpc.approvalRules.set({
        scope,
        effect,
        matchKind: rule.matchKind,
        matchValue: rule.matchValue,
      });
      // Saving replaces the rule's other effect on the same match.
      await setRules((current) => [...current.filter((other) => other.id !== rule.id), saved]);
    }, t`Could not save rule`);

  const removeRule = (rule: ActionApprovalRule) =>
    save(async () => {
      await rpc.approvalRules.remove({ scope, id: rule.id });
      await setRules((current) => current.filter((other) => other.id !== rule.id));
    }, t`Could not remove rule`);

  return (
    <div data-testid="approval-settings" className="min-w-0 max-w-xl space-y-8">
      <SettingsGroup>
        <SettingsRow
          label={<Trans>Mode</Trans>}
          help={{
            label: t`Approval mode`,
            description: t`Auto reviews actions against your request. Ask requests your permission before changes. Never ask skips these approval questions; tool and service limits still apply.`,
          }}
          control={
            <ToggleGroup
              aria-label={t`Mode`}
              data-testid="approval-mode"
              value={autoReview ? [autoReview.mode] : []}
              onValueChange={([next]) => {
                if (next && next !== autoReview?.mode) void setMode(next as ApprovalMode);
              }}
              disabled={loading || saving || !autoReview}
              spacing={1}
              className={segmented}
            >
              {modes.map(({ mode, label }) => (
                <ToggleGroupItem key={mode} value={mode} className={segment}>
                  {label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          }
        >
          {autoReview?.mode === "auto" && !autoReview.checkerAvailable ? (
            <p className="mt-1 text-[13px] text-muted-foreground">
              <Trans>Add a model in Settings to use this.</Trans>
            </p>
          ) : null}
        </SettingsRow>
        <form
          className="@container space-y-2 px-4 py-3"
          onSubmit={(event) => {
            event.preventDefault();
            requireApproval();
          }}
        >
          <label htmlFor={fieldId} className="block text-[14px] text-foreground">
            <Trans>Exact tool identifier</Trans>
          </label>
          <div className="flex flex-col gap-2 @sm:flex-row">
            <Input
              id={fieldId}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={toolId}
              aria-invalid={invalidToolId || undefined}
              aria-describedby={
                invalidToolId ? `${fieldId}-help ${fieldId}-error` : `${fieldId}-help`
              }
              disabled={saving || rulesQuery.isPending || rulesQuery.isError}
              onChange={(event) => {
                setToolId(event.target.value);
                setInvalidToolId(false);
                setDuplicate(null);
              }}
            />
            <Button
              type="submit"
              variant="outline"
              className="shrink-0"
              disabled={saving || rulesQuery.isPending || rulesQuery.isError || !toolId}
            >
              <Trans>Require approval</Trans>
            </Button>
          </div>
          <p id={`${fieldId}-help`} className="text-[13px] text-muted-foreground">
            <Trans>
              Even if you choose “Never ask”, we’ll ask your permission if another Mico requests
              this action. Internal read-only tools are exempt.
            </Trans>
          </p>
          {invalidToolId ? (
            <p id={`${fieldId}-error`} role="alert" className="text-[13px] text-destructive">
              <Trans>Enter a tool identifier with no spaces and at most 256 characters.</Trans>
            </p>
          ) : null}
          {duplicate ? (
            <p role="status" className="text-[13px] text-muted-foreground">
              <Trans>This tool already has a rule.</Trans>
            </p>
          ) : null}
        </form>
      </SettingsGroup>
      {rules.length > 0 ? (
        <SettingsGroup data-testid="approval-rules">
          {rules.map((rule) => (
            <SettingsRow
              key={rule.id}
              label={
                rule.matchKind === "tool" ? (
                  <span
                    id={`${fieldId}-rule-${rule.id}`}
                    tabIndex={-1}
                    className="wrap-anywhere focus:underline"
                  >
                    {ruleLabel(rule)}
                  </span>
                ) : (
                  ruleLabel(rule)
                )
              }
              control={
                <>
                  {rule.matchKind === "category" ? (
                    <span className="text-[13px] text-muted-foreground">
                      {rule.effect === "always_allow" ? (
                        <Trans>Allow</Trans>
                      ) : rule.effect === "deny" ? (
                        <Trans>Block</Trans>
                      ) : (
                        <Trans>Ask</Trans>
                      )}
                    </span>
                  ) : (
                    <ToggleGroup
                      aria-label={ruleLabel(rule)}
                      value={[rule.effect]}
                      onValueChange={([next]) => {
                        if (next === "always_allow" || next === "deny") void setEffect(rule, next);
                      }}
                      disabled={saving}
                      spacing={1}
                      className={segmented}
                    >
                      <ToggleGroupItem value="always_allow" className={segment}>
                        <Trans>Allow</Trans>
                      </ToggleGroupItem>
                      {/* Ask stays visible while it is the current effect. */}
                      {rule.effect === "require_approval" ? (
                        <ToggleGroupItem value="require_approval" className={segment}>
                          <Trans>Ask</Trans>
                        </ToggleGroupItem>
                      ) : null}
                      <ToggleGroupItem value="deny" className={segment}>
                        <Trans>Block</Trans>
                      </ToggleGroupItem>
                    </ToggleGroup>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-muted-foreground"
                    disabled={saving}
                    onClick={() => void removeRule(rule)}
                  >
                    <Trans>Remove</Trans>
                  </Button>
                </>
              }
            />
          ))}
        </SettingsGroup>
      ) : null}
      {error ? <p className="text-[13px] text-destructive">{error}</p> : null}
    </div>
  );
}

function findToolRule(rules: ActionApprovalRule[], toolId: string) {
  const normalized = toolId.toLowerCase();
  return rules.find(
    (rule) => rule.matchKind === "tool" && rule.matchValue.toLowerCase() === normalized,
  );
}

/** A site reads as itself; a tool, connector or older category by its name. */
function ruleLabel(rule: ActionApprovalRule): string {
  return rule.matchKind === "site" ? rule.matchValue : humanizeToolName(rule.matchValue);
}
