import { useLingui } from "@lingui/react/macro";
import { Button } from "@mycellios/ui-web";
import { SheetClose, SheetContent, SheetTitle } from "@mycellios/ui-web/components/ui/sheet";
import { X } from "lucide-react";
import type { ReactNode } from "react";

export function TaskActivitySheetContent({ children }: { children: ReactNode }) {
  const { t } = useLingui();
  return (
    <SheetContent side="bottom" showCloseButton={false} className="max-h-[80dvh] gap-2 overflow-y-auto overscroll-contain rounded-t-2xl px-5 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] motion-reduce:transition-none">
      <div className="flex min-h-12 items-center justify-between gap-2">
        <SheetTitle>{t`Task activity`}</SheetTitle>
        <SheetClose render={<Button variant="ghost" size="icon" className="size-12" aria-label={t`Close`} />}><X /></SheetClose>
      </div>
      {children}
    </SheetContent>
  );
}
