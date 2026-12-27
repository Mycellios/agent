import { useLingui } from "@lingui/react/macro";
import { Button } from "@mycellios/ui-web";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@mycellios/ui-web/components/ui/dropdown-menu";
import { ChevronDown, List } from "lucide-react";
import type { RefObject } from "react";
import { useRef, useState } from "react";

// Only static section titles. Never index identities, individual Micos or form values.
const titles = [
  ".rk-general-settings",
  ".rk-profile-settings",
  "[data-testid='sign-in-methods']",
  "[data-testid='mico-behavior-settings']",
  ":scope > .rk-settings-panel",
  ":scope",
]
  .map(
    (parent) =>
      `${parent} > :is([data-slot="settings-group"], [data-slot="settings-section"]) > h3`,
  )
  .concat(".rk-profile-section > h3", ".rk-profile-empty > div > h3")
  .join(", ");

function visible(heading: HTMLElement) {
  if (heading.closest('[hidden], [aria-hidden="true"], [inert]')) return false;
  return (
    heading.checkVisibility?.({ visibilityProperty: true }) ??
    getComputedStyle(heading).display !== "none"
  );
}

export function SettingsJumpMenu({ page }: { page: RefObject<HTMLDivElement | null> }) {
  const { t } = useLingui();
  const [items, setItems] = useState<HTMLElement[]>([]);
  const selected = useRef<HTMLElement | null>(null);
  return (
    <DropdownMenu
      modal={false}
      onOpenChange={(open) => {
        if (!open) return;
        selected.current = null;
        setItems(
          Array.from(page.current?.querySelectorAll<HTMLElement>(titles) ?? []).filter(
            (heading) => visible(heading) && heading.textContent?.trim(),
          ),
        );
      }}
    >
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            className="rk-settings-jump max-w-[42%] @max-3xl/settings-shell:min-h-11"
            aria-label={t`Jump to…`}
            title={t`Jump to…`}
            data-testid="settings-jump"
          />
        }
      >
        <span className="truncate">{t`Jump to…`}</span>
        <ChevronDown aria-hidden size={14} />
        <List className="rk-settings-jump-icon" aria-hidden size={16} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-max max-w-[min(22rem,var(--available-width))]"
        finalFocus={() => {
          const target = selected.current;
          if (!target || !page.current?.contains(target) || !visible(target)) return true;
          target.tabIndex = -1;
          target.scrollIntoView({ block: "start" });
          return target;
        }}
      >
        {items.map((heading, index) => (
          <DropdownMenuItem
            key={index}
            className="min-h-8 whitespace-normal wrap-anywhere max-md:min-h-11"
            onClick={() => {
              selected.current = heading;
            }}
          >
            {heading.textContent}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
