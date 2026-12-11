import { useMicoAccess } from "../../lib/use-mico-access";
import { BuiltinDetail } from "./BuiltinDetail";

/** The page of a built-in app with its Space data: it reads which Micos may use the app's accounts, and changes it,
 * only while the page is open, so the Integrations list itself never loads Mico access. */
export function BuiltinDetailConnected({ activeBotId, ...props }: Omit<Parameters<typeof BuiltinDetail>[0], "access"> & { activeBotId?: string | undefined }) {
  const access = useMicoAccess(activeBotId);
  return <BuiltinDetail {...props} access={access} />;
}
