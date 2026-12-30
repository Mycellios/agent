import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import type { Category } from "./catalog";

export function ConnectorIcon({
  name,
  logo,
  large = false,
}: {
  name: string;
  logo?: string | null | undefined;
  large?: boolean;
}) {
  const [loaded, setLoaded] = useState<string>();
  const ready = logo && loaded === logo;
  return (
    <span
      aria-hidden="true"
      className={`rk-connector-icon relative grid shrink-0 place-items-center overflow-hidden rounded-xl bg-accent font-semibold text-foreground ${large ? "size-12 text-base" : "size-9 text-sm"}`}
    >
      {ready ? null : [...name][0]}
      {logo ? (
        <img
          key={logo}
          src={logo}
          alt=""
          loading="lazy"
          decoding="async"
          onLoad={() => setLoaded(logo)}
          onError={() => setLoaded(undefined)}
          className={`absolute inset-0 size-full object-contain dark:bg-favicon-plate ${ready ? "" : "opacity-0"}`}
        />
      ) : null}
    </span>
  );
}

export function CategoryName({ category }: { category: Category }) {
  switch (category) {
    case "code":
      return <Trans>Programming</Trans>;
    case "design":
      return <Trans>Design</Trans>;
    case "data":
      return <Trans>Data and analytics</Trans>;
    case "documents":
      return <Trans>Documents</Trans>;
    case "productivity":
      return <Trans>Productivity</Trans>;
    default:
      return <Trans>Other apps</Trans>;
  }
}
