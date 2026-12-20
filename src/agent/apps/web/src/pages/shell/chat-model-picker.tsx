import { Trans, useLingui } from "@lingui/react/macro";
import { isSmallMicoContext, parsePairedAntseedModelId } from "@mycellios/contracts";
import type { ChatModelChoice } from "@mycellios/core";
import { filterModelChoices, groupModelChoices, MODEL_SEARCH_THRESHOLD } from "@mycellios/core";
import {
  Button,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mycellios/ui-web";
import { Tooltip, TooltipContent, TooltipTrigger } from "@mycellios/ui-web/components/ui/tooltip";
import { ChevronDownIcon, LayoutGrid, Settings2 } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { InfoTooltip } from "../../components/InfoTooltip";
import { SmallContextHint, SmallContextMark } from "../../components/SmallContextMark";
import { TextOnlyMark } from "../../components/TextOnlyMark";
import { ProviderLogo, providerLogoKey } from "../../components/ProviderLogo";

const PROVIDER_BRANDS: Partial<Record<string, string>> = {
  openai: "ChatGPT",
  claude: "Claude",
  opencode: "OpenCode",
  gemini: "Gemini",
  cursor: "Cursor",
  kimi: "Kimi",
};

/** A chat's model: a themed select, with search once there are too many choices to scan. */

export function ChatModelPicker({
  id,
  choices,
  value,
  onChange,
  inline = false,
  defaultKey,
  onManage,
  providerIds,
  nativeHost,
  initialProvider,
  onProviderChange,
  modelOrigins,
  freeModels,
  recommendedModels,
  providerContent,
  mycelliosCatalogReady = true,
  catalogProviders,
  onExplore,
}: {
  id: string;
  /** unavailableLabel replaces the generic Unavailable when the reason is known. */
  choices: readonly (ChatModelChoice & { unavailable?: boolean; unavailableLabel?: string })[];
  value: string;
  onChange: (key: string) => void;
  inline?: boolean;
  defaultKey?: string;
  onManage?: () => void;
  providerIds?: Readonly<Record<string, string>>;
  nativeHost?: "desktop" | "server";
  initialProvider?: string | null;
  onProviderChange?: (provider: string | null) => void;
  modelOrigins?: Readonly<Record<string, "network" | "antseed" | "vast">>;
  /** AntSeed models with an exact-zero price; they lead the AntSeed group. */
  freeModels?: ReadonlySet<string>;
  /** Models the account catalog recommends; they lead their group. */
  recommendedModels?: ReadonlySet<string>;
  providerContent?: (provider: string) => ReactNode;
  mycelliosCatalogReady?: boolean;
  catalogProviders?: readonly string[];
  onExplore?: (provider: string) => void;
}) {
  const { t } = useLingui();
  const imagesHintId = useId();
  const contextHintId = useId();
  const defaultHintId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [olderOpen, setOlderOpen] = useState<ReadonlySet<string>>(() => new Set());
  const providers = [...new Set([...Object.keys(providerIds ?? {}), ...choices.flatMap((choice) => choice.providerLabel ? [choice.providerLabel] : [])])];
  const current = choices.find(choice => choice.key === (value || defaultKey))?.providerLabel;
  const multiple = new Set(choices.map(choice => choice.providerLabel).filter(Boolean)).size > 1;
  // Undefined follows the Mico on open. Null explicitly browses all connections.
  const [provider, setProvider] = useState<string | null | undefined>(initialProvider ?? undefined);
  const all = inline && multiple && provider === null;
  const activeProvider = all ? undefined : provider && providers.includes(provider) ? provider : current ?? providers[0];
  const rail = useRef<HTMLDivElement>(null);
  useEffect(() => {
    rail.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeProvider]);
  const providerId = (name: string) =>
    providerIds?.[name] ?? choices.find(choice => choice.providerLabel === name)?.provider;
  const runProgram = (program: string) => t`Run ${program}`;
  const providerOrigin = (name: string) => {
    const id = providerId(name);
    if (id?.startsWith("native-")) {
      if (nativeHost === "desktop") return t`On the Mico's PC`;
      if (nativeHost === "server") return t`In the cloud`;
      return t`Agent program`;
    }
    return t`Connection`;
  };
  const unavailableKeys = new Map(choices.filter(choice => choice.unavailable).map(choice => [choice.key, choice.unavailableLabel] as const));
  const grouped = useMemo(() => {
    if (!inline) return groupModelChoices(choices, query);
    const groups = new Map<string, ChatModelChoice[]>();
    if (activeProvider === "Mycellios") groups.set(activeProvider, []);
    for (const choice of filterModelChoices(choices, query)) {
      const name = choice.providerLabel ?? "";
      if (!all && activeProvider && name !== activeProvider) continue;
      const data = groups.get(name) ?? [];
      const row = { ...choice, title: choice.title ?? choice.modelLabel ?? choice.label };
      if (choice.key === value && !query.trim() && name !== "Mycellios") data.unshift(row);
      else data.push(row);
      groups.set(name, data);
    }
    return [...groups].sort(([a], [b]) => Number(b === current) - Number(a === current))
      .map(([key, data]) => ({ key, heading: all ? key : undefined, data }));
  }, [choices, inline, activeProvider, all, current, query, value]);
  const keepNetworkSection = inline && !query.trim() && modelOrigins !== undefined &&
    (activeProvider === "Mycellios" || grouped.some(section => section.key === "Mycellios"));
  const sections = grouped.flatMap(section => {
    if (!inline || section.key !== "Mycellios" || !modelOrigins) return [section];
    const external = section.data.filter(choice => modelOrigins[choice.key] === "antseed");
    return [
      { key: "mycellios-network", heading: t`Mycellios network`, data: section.data.filter(choice => modelOrigins[choice.key] === "network") },
      { key: "mycellios-antseed-free", heading: t`Free`, data: external.filter(choice => freeModels?.has(choice.key))
        .sort((a, b) => Number(Boolean(recommendedModels?.has(b.key))) - Number(Boolean(recommendedModels?.has(a.key)))) },
      { key: "mycellios-vast", heading: "Mycellios", data: section.data.filter(choice => modelOrigins[choice.key] === "vast") },
      { key: "mycellios-antseed", heading: "AntSeed", data: external.filter(choice => !freeModels?.has(choice.key)) },
      { ...section, data: section.data.filter(choice => !modelOrigins[choice.key]) },
    ].filter(group => group.data.length || keepNetworkSection && group.key === "mycellios-network");
  });
  const selected = choices.find((choice) => choice.key === value) ?? choices[0];
  const textOnly = selected?.images === false;
  const imagesHint = <span id={imagesHintId} hidden>{t`Can't read images`}</span>;
  // The small-context note exists only while some choice needs it. It informs and never blocks.
  const smallContext = (choice: ChatModelChoice | undefined) => isSmallMicoContext(choice?.contextWindow);
  const contextHint = choices.some(smallContext) ? <SmallContextHint id={contextHintId} /> : null;
  const describedBy = (choice: ChatModelChoice | undefined) =>
    [choice?.images === false ? imagesHintId : null, smallContext(choice) ? contextHintId : null,
      inline && choice?.key && choice.key === defaultKey ? defaultHintId : null]
      .filter(Boolean).join(" ") || undefined;

  if (!inline && !unavailableKeys.size && choices.length <= MODEL_SEARCH_THRESHOLD) {
    return (
      <Select value={value} onValueChange={(key) => { if (key !== null) onChange(key); }}>
        {imagesHint}
        {contextHint}
        <SelectTrigger
          id={id}
          className="mt-2 w-full min-h-8 py-1.5 data-[size=default]:h-auto *:data-[slot=select-value]:whitespace-normal *:data-[slot=select-value]:wrap-anywhere"
          aria-describedby={describedBy(selected)}
        >
          <SelectValue>{selected?.label}</SelectValue>
          {smallContext(selected) ? <SmallContextMark /> : null}
          {textOnly ? <span className="text-muted-foreground"><TextOnlyMark /></span> : null}
        </SelectTrigger>
        <SelectContent align="start" alignItemWithTrigger={false}>
          <SelectGroup>
            {choices.map((choice) => (
              <SelectItem key={choice.key} value={choice.key}>
                {choice.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    );
  }

  function openChange(next: boolean) {
    setOpen(next);
    if (!next) setQuery("");
  }

  // Older models fold under one row per section; a search and the current choice show them.
  const searching = query.trim() !== "";
  const folded = (choice: ChatModelChoice) =>
    !searching && choice.listing === "older" && choice.key !== value && choice.key !== defaultKey;
  function olderCount(data: readonly ChatModelChoice[]) {
    return data.filter(folded).length;
  }
  function visibleChoices(section: string, data: readonly ChatModelChoice[]) {
    return olderOpen.has(section) ? data : data.filter((choice) => !folded(choice));
  }
  function toggleOlder(section: string) {
    setOlderOpen((current) => {
      const next = new Set(current);
      if (next.has(section)) next.delete(section);
      else next.add(section);
      return next;
    });
  }

  const options = (
    <Command
      id={inline ? id : undefined}
      shouldFilter={false}
      className={`h-auto min-h-0 max-h-(--available-height) rounded-none bg-popover *:data-[slot=command-input-wrapper]:shrink-0 ${inline ? "*:data-[slot=command-input-wrapper]:p-0 [&_[data-slot=input-group]]:h-8! [&_[data-slot=input-group]]:rounded-md! [&_[data-slot=input-group]]:border-0! [&_[data-slot=input-group]]:bg-muted/50! [&_[data-slot=command-input]]:pe-2.5" : ""}`}
    >
      <CommandInput
        value={query}
        onValueChange={setQuery}
        placeholder={t`Search models`}
        aria-label={t`Search models`}
      />
      <CommandList className="min-h-0 max-h-[22rem] flex-1 overflow-y-auto" key={activeProvider ?? "all"}>
        {!keepNetworkSection ? <CommandEmpty>
          <Trans>No matching models</Trans>
        </CommandEmpty> : null}
        {sections.map((section) => (
          <CommandGroup key={section.key} forceMount={keepNetworkSection && section.key === "mycellios-network"}
            className={inline ? "p-0 pt-1" : undefined} heading={all && section.heading ? (
              <span className="flex items-center gap-2 py-0.5 font-semibold">
                <ProviderLogo name={section.data[0]?.providerLabel ?? "Mycellios"} providerId={section.data[0]?.provider} />
                <span className="min-w-0 wrap-anywhere">{section.data[0]?.provider?.startsWith("native-") ? runProgram(section.heading) : section.heading}</span>
                {section.data[0]?.provider?.startsWith("native-") ? <span className="min-w-0 wrap-anywhere font-normal">· {providerOrigin(section.key)}</span> : null}
              </span>
            ) : section.heading}>
            {section.key === "mycellios-network" && section.data.length === 0 && mycelliosCatalogReady ? (
              <p role="status" className="px-2.5 py-2 text-xs text-muted-foreground">{t`No chat models available right now.`}</p>
            ) : null}
            {visibleChoices(section.key, section.data).map((choice) => (
              <CommandItem
                key={choice.key}
                aria-label={choice.label}
                title={inline ? choice.label : undefined}
                // cmdk falls back to the row's text for an empty value.
                value={choice.key || "space-default"}
                data-checked={choice.key === value}
                disabled={unavailableKeys.has(choice.key)}
                className={inline
                  ? "min-h-10 gap-2 rounded-md px-2.5 py-2 text-sm pointer-coarse:min-h-11 data-[checked=true]:font-medium"
                  : undefined}
                aria-describedby={describedBy(choice)}
                onSelect={() => {
                  onChange(choice.key);
                  openChange(false);
                }}
              >
                <span className="flex min-w-0 flex-1 flex-col items-start">
                  <span className="max-w-full whitespace-normal wrap-anywhere" dir="auto">{choice.title ?? choice.label}</span>
                  {inline && choice.key && choice.key === defaultKey ? (
                    <span id={defaultHintId} className="text-xs font-normal text-muted-foreground">{t`Default model`}</span>
                  ) : null}
                  {unavailableKeys.has(choice.key) ? <span className="text-xs text-muted-foreground">{unavailableKeys.get(choice.key) ?? t`Unavailable`}</span> : null}
                </span>
                {!inline && choice.listing === "new" ? (
                  <span className="shrink-0 rounded-full bg-accent px-1.5 text-[11px] text-muted-foreground">{t`New`}</span>
                ) : null}
                {smallContext(choice) ? <SmallContextMark /> : null}
                {choice.images === false ? (
                  <span className="shrink-0 text-muted-foreground">
                    <TextOnlyMark />
                  </span>
                ) : null}
              </CommandItem>
            ))}
            {olderCount(section.data) > 0 ? (
              <CommandItem
                value={`older-models:${section.key}`}
                aria-label={t`Older models`}
                aria-expanded={olderOpen.has(section.key)}
                className={inline
                  ? "min-h-7 gap-2 rounded-md px-2.5 py-1 text-sm text-muted-foreground [&>svg:last-child]:hidden"
                  : "text-muted-foreground"}
                onSelect={() => toggleOlder(section.key)}
              >
                <ChevronDownIcon
                  aria-hidden
                  className={`size-3.5 shrink-0 transition-transform ${olderOpen.has(section.key) ? "" : "-rotate-90"}`}
                />
                <span className="min-w-0 flex-1 truncate">{t`Older models`}</span>
                {olderOpen.has(section.key) ? null : (
                  <span className="shrink-0 text-xs">{olderCount(section.data)}</span>
                )}
              </CommandItem>
            ) : null}
          </CommandGroup>
        ))}
      </CommandList>
    </Command>
  );

  if (inline) {
    const routes = providers.map(name => {
      const id = providerId(name);
      return { name, id, brand: providerLogoKey(name, id) };
    });
    const nativeBrands = new Set(routes.filter(route => route.id?.startsWith("native-")).map(route => route.brand));
    const families = new Map<string, { label: string; routes: typeof routes }>();
    for (const route of routes) {
      const brand = nativeBrands.has(route.brand) ? PROVIDER_BRANDS[route.brand] : undefined;
      const key = brand ? `brand:${route.brand}` : `provider:${route.name}`;
      const family = families.get(key);
      if (family) family.routes.push(route);
      else families.set(key, { label: brand ?? route.name, routes: [route] });
    }
    const activeFamilyKey = [...families].find(([, family]) => family.routes.some(route => route.name === activeProvider))?.[0];
    const activeFamily = activeFamilyKey ? families.get(activeFamilyKey) : undefined;
    const hasAlternatives = (activeFamily?.routes.length ?? 0) > 1;
    const activeId = activeProvider ? providerId(activeProvider) : undefined;
    const linkedPc = activeId === "device" && choices.some(choice =>
      choice.providerLabel === activeProvider && choice.modelId && parsePairedAntseedModelId(choice.modelId));
    const browseProvider = (name: string | null) => {
      setProvider(name);
      onProviderChange?.(name);
      setQuery("");
    };
    const entries = [...families].map(([key, family]) => {
      const route = family.routes.find(item => item.name === current) ?? family.routes[0]!;
      return { key, route, label: family.routes.length > 1 ? family.label : route.name };
    });
    const tabs = [...(multiple ? [{ key: "all", route: null, label: t`All providers` }] : []), ...entries];
    const selectedTab = all ? "all" : activeFamilyKey;
    return (
      <div className="flex min-w-0 flex-col sm:flex-row">
        {imagesHint}
        {contextHint}
        {tabs.length > 1 ? (
          <div className="relative h-14 shrink-0 border-b border-border bg-muted/40 sm:h-auto sm:w-14 sm:border-e sm:border-b-0">
            <div ref={rail} role="toolbar" aria-label={t`Providers`}
              className="absolute inset-0 flex items-center gap-1 overflow-auto p-1.5 sm:flex-col"
              onKeyDown={event => {
                const delta = ["ArrowDown", "ArrowRight"].includes(event.key) ? 1
                  : ["ArrowUp", "ArrowLeft"].includes(event.key) ? -1 : 0;
                if (!delta) return;
                event.preventDefault();
                const buttons = [...event.currentTarget.querySelectorAll("button")];
                const index = buttons.indexOf(event.target as HTMLButtonElement);
                const next = buttons[(index + delta + buttons.length) % buttons.length];
                next?.focus();
                next?.click();
              }}>
              {tabs.map(({ key, route, label }) => (
                <Tooltip key={key}>
                  <TooltipTrigger render={<Button type="button" size="icon" variant="ghost" />}
                    aria-label={label} aria-pressed={selectedTab === key} tabIndex={selectedTab === key ? 0 : -1}
                    className="size-11 shrink-0 rounded-lg opacity-60 hover:opacity-100 aria-pressed:bg-accent aria-pressed:opacity-100"
                    onClick={() => { if (key !== selectedTab) browseProvider(route?.name ?? null); }}>
                    {route ? <ProviderLogo name={route.name} providerId={route.id} /> : <LayoutGrid aria-hidden className="size-5" />}
                  </TooltipTrigger>
                  <TooltipContent side="right">{label}</TooltipContent>
                </Tooltip>
              ))}
            </div>
          </div>
        ) : null}
        <div className="min-w-0 flex-1 space-y-2 p-3 sm:min-h-64">
          <div className="flex min-h-7 items-center gap-2 ps-1">
            <span className="min-w-0 flex-1 text-sm font-semibold wrap-anywhere" dir="auto">
              {tabs.find(tab => tab.key === selectedTab)?.label ?? t`Models`}
            </span>
            {hasAlternatives && activeFamily ? (
              <InfoTooltip label={activeFamily.label} icon="info">
                {t`Using models keeps the Mycellios engine. Running a program uses the provider configured in that program.`}
              </InfoTooltip>
            ) : null}
          </div>
          {hasAlternatives && activeFamily ? (
            <div className="flex flex-wrap items-stretch gap-1" role="group" aria-label={activeFamily.label}>
              {activeFamily.routes.map(({ name, id }) => {
                const source = providerOrigin(name);
                const runsProgram = id?.startsWith("native-") === true;
                const program = id === "native-codex" ? "Codex" : name;
                const providerName = name === `${activeFamily.label} · ${source}` ? source : name;
                const title = runsProgram
                  ? runProgram(program)
                  : providerName;
                return (
                  <Button key={name} type="button" size="sm" variant={name === activeProvider ? "secondary" : "ghost"}
                    aria-pressed={name === activeProvider}
                    className="h-auto min-h-8 min-w-0 max-w-full flex-col items-start justify-center gap-0.5 rounded-md px-2 py-1.5 text-start whitespace-normal"
                    onClick={() => browseProvider(name)}>
                    <span className="max-w-full wrap-anywhere text-xs leading-tight" dir="auto">{title}</span>
                    {runsProgram ? <span className="text-xs leading-tight text-muted-foreground">{source}</span> : null}
                  </Button>
                );
              })}
            </div>
          ) : null}
          {!hasAlternatives && activeProvider && (linkedPc || activeId?.startsWith("native-")) ? (
            <p className="px-1 text-xs text-muted-foreground">{linkedPc ? t`Via a linked PC` : providerOrigin(activeProvider)}</p>
          ) : null}
          {(activeProvider && providerContent?.(activeProvider)) ?? options}
          {activeProvider && catalogProviders?.includes(activeProvider) && onExplore ? (
            <Button type="button" variant="ghost" size="sm" className="mt-1 w-full justify-start gap-2" onClick={() => onExplore(activeProvider)}>
              {t`Explore catalog`}
            </Button>
          ) : null}
          {onManage ? (
            <div className="border-t border-border pt-2">
              <Button type="button" size="sm" variant="ghost" className="w-full justify-start gap-2 text-muted-foreground" onClick={onManage}>
                <Settings2 aria-hidden />
                {t`Manage models`}
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <Popover open={open} onOpenChange={openChange}>
      {imagesHint}
      {contextHint}
      <PopoverTrigger
        id={id}
        aria-describedby={describedBy(selected)}
        className="mt-2 flex min-h-8 py-1.5 w-full items-center justify-between gap-2 rounded-lg border border-input bg-transparent pr-2.5 pl-2.5 text-start text-sm text-foreground outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30 dark:hover:bg-input/50"
      >
        <span className="min-w-0 whitespace-normal wrap-anywhere">{selected?.label}</span>
        <span className="flex shrink-0 items-center gap-2 text-muted-foreground">
          {smallContext(selected) ? <SmallContextMark /> : null}
          {textOnly ? <TextOnlyMark /> : null}
          <ChevronDownIcon className="size-4" aria-hidden="true" />
        </span>
      </PopoverTrigger>
      {open ? (
        <PopoverContent
          align="start"
          side="bottom"
          collisionAvoidance={{ side: "flip", align: "shift", fallbackAxisSide: "none" }}
          className="w-(--anchor-width) max-h-(--available-height) gap-0 overflow-hidden bg-popover p-0 opacity-100 animate-none! backdrop-filter-none"
        >
          {options}
        </PopoverContent>
      ) : null}
    </Popover>
  );
}
