import { I18nProvider } from "@lingui/react";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { bootstrapI18n, i18n } from "../../src/lib/i18n";
import { applyResolvedAppearance } from "../../src/lib/ui-appearance";
import { AccountProjects } from "../../src/pages/shell/AccountProjects";
import { NewSpaceDialog } from "../../src/pages/shell/dialogs";
import "../../src/styles.css";

function Demo() {
  const [currentId, select] = useState("finance");
  const [creating, create] = useState(false);
  const [action, log] = useState("");
  const [spaces, setSpaces] = useState([
    { id: "account", name: "Personal", isDefault: true, bots: Array(65).fill({ id: "a" }), groups: [] },
    { id: "finance", name: "Finanzas", isDefault: false, bots: Array(4).fill({ id: "f" }), groups: [] },
    { id: "sales", name: "Ventas y desarrollo de negocio internacional", isDefault: false, bots: [], groups: [] },
  ]);
  return <aside className="min-h-screen w-full bg-sidebar p-3 text-sidebar-foreground md:w-64">
    <AccountProjects spaces={spaces} currentId={currentId} shared={[]} onOpen={select}
      onSettings={log} onFiles={() => log("files")} onMemory={() => log("memory")}
      onShared={log} onCreate={() => create(true)} />
    <output>{action}</output>
    {creating && <NewSpaceDialog onCancel={() => create(false)} onConfirm={async name => {
      setSpaces([...spaces, { id: name, name, isDefault: false, bots: [], groups: [] }]);
      create(false);
    }} />}
  </aside>;
}
applyResolvedAppearance(location.search.includes("dark") ? "dark" : "light");
void bootstrapI18n("es").then(() => createRoot(document.getElementById("root")!).render(
  <I18nProvider i18n={i18n}><Demo /></I18nProvider>,
));
