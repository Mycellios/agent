import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { type MarkdownLabels, MarkdownLabelsContext, MarkdownLinkPromptProvider } from "@mycellios/chat-ui/web";
import { type ReactNode, useMemo } from "react";

export function MarkdownLinkPrompt({ children }: { children: ReactNode }) {
  const { t } = useLingui();
  // Kept across renders: every table and code block in a chat reads it.
  const labels = useMemo<MarkdownLabels>(() => ({
    copied: t`Copied`,
    copyCode: t`Copy code`,
    copyDiagram: t`Copy diagram source`,
    table: t`Table`,
    row: t`Row`,
    noRows: t`No rows`,
    copyRows: t`Copy rows`,
    downloadCsv: t`Download CSV`,
    expandTable: t`Expand table`,
    closeTable: t`Close table`,
    previousPage: t`Previous page`,
    nextPage: t`Next page`,
    rowCount: (count) => t`${plural(count, { one: "# row", other: "# rows" })}`,
    rowRange: (from, to, total) => t`${from}–${to} of ${total} rows`,
    page: (page, pages) => t`Page ${page} of ${pages}`,
    sortBy: (column) => t`Sort by ${column}`,
    sortedAscending: (column) => t`Sorted by ${column}, ascending`,
    sortedDescending: (column) => t`Sorted by ${column}, descending`,
    sortCleared: t`Sort cleared`,
  }), [t]);
  return (
    <MarkdownLinkPromptProvider
      copy={{
        title: t`Open external link?`,
        cancel: t`Cancel`,
        open: t`Open`,
      }}
    >
      <MarkdownLabelsContext.Provider value={labels}>{children}</MarkdownLabelsContext.Provider>
    </MarkdownLinkPromptProvider>
  );
}
