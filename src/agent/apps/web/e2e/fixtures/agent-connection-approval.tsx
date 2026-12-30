import { I18nProvider } from "@lingui/react";
import { createRoot } from "react-dom/client";
import { type AskBlock, AskCard } from "../../src/components/AskCard";
import { bootstrapI18n, i18n } from "../../src/lib/i18n";
import "../../src/styles.css";

const block = (window as Window & { approvalFixture?: AskBlock }).approvalFixture;
if (block?.kind !== "ask") throw new Error("Expected approval card");
void bootstrapI18n("en").then(() => {
  createRoot(document.getElementById("root")!).render(
    <I18nProvider i18n={i18n}>
      <main className="mx-auto max-w-xl p-6">
        <AskCard
          block={block}
          canAnswer
          canDismiss={false}
          onAnswer={async () => undefined}
          onDismiss={async () => undefined}
        />
      </main>
    </I18nProvider>,
  );
});
