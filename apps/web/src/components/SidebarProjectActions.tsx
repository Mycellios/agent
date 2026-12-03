import { Trans, useLingui } from "@lingui/react/macro";
import type { ProjectSummary } from "@mycellios/contracts";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, Button, Dialog, DialogContent,
  DialogFooter, DialogHeader, DialogTitle, DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuTrigger, Input,
} from "@mycellios/ui-web";
import { Ellipsis, Pencil, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { RpcClient } from "../lib/rpc";

export function SidebarProjectActions({ project, rpc, onRefresh }: {
  project: ProjectSummary;
  rpc: RpcClient;
  onRefresh: () => void;
}) {
  const { t } = useLingui();
  const [mode, setMode] = useState<"edit" | "remove" | null>(null);
  const [name, setName] = useState(project.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);
  const saving = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  function open(next: "edit" | "remove") {
    setName(project.name);
    setError("");
    setMode(next);
  }

  function close(open: boolean) {
    if (!open && !saving.current) setMode(null);
  }

  async function save() {
    if (!mode || saving.current || (mode === "edit" && !name.trim())) return;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      if (mode === "edit") await rpc.development.saveProject({ id: project.id, name: name.trim() });
      else await rpc.development.removeProject({ id: project.id });
      if (!alive.current) return;
      setMode(null);
      onRefresh();
    } catch {
      if (alive.current) setError(mode === "edit"
        ? t`Could not save the project. Try again.`
        : t`Could not delete the project. Try again.`);
    } finally {
      saving.current = false;
      if (alive.current) setBusy(false);
    }
  }

  return <>
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" className="shrink-0"
        aria-label={t`Project options`} title={t`Project options`} />}>
        <Ellipsis size={14} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={() => open("edit")}><Pencil /><Trans>Edit project</Trans></DropdownMenuItem>
        {project.canRemove ? <DropdownMenuItem variant="destructive" onClick={() => open("remove")}>
          <Trash2 /><Trans>Delete project</Trans>
        </DropdownMenuItem> : null}
      </DropdownMenuContent>
    </DropdownMenu>
    <Dialog open={mode === "edit"} onOpenChange={close}>
      <DialogContent>
        <form className="space-y-4" onSubmit={event => { event.preventDefault(); void save(); }}>
          <DialogHeader><DialogTitle><Trans>Edit project</Trans></DialogTitle></DialogHeader>
          <Input aria-label={t`Project name`} autoFocus value={name} maxLength={100} disabled={busy}
            onChange={event => setName(event.target.value)} />
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => close(false)}><Trans>Cancel</Trans></Button>
            <Button type="submit" disabled={busy || !name.trim() || name.trim() === project.name}><Trans>Save</Trans></Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    <AlertDialog open={mode === "remove"} onOpenChange={close}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle><Trans>Delete project</Trans></AlertDialogTitle>
          <p className="break-words text-sm font-medium">{project.name}</p>
          <AlertDialogDescription>
            <Trans>The project will disappear from Projects. Its conversations and files will be kept.</Trans>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}><Trans>Cancel</Trans></AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={busy} onClick={() => { void save(); }}>
            <Trans>Delete project</Trans>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>;
}
