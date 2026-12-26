import { createContext } from "react";

/** The fixed words the web renderer adds around a message's own content. The app translates them. */
export type MarkdownLabels = {
  copied: string;
  copyCode: string;
  copyDiagram: string;
  table: string;
  row: string;
  noRows: string;
  copyRows: string;
  downloadCsv: string;
  expandTable: string;
  closeTable: string;
  previousPage: string;
  nextPage: string;
  rowCount: (count: number) => string;
  rowRange: (from: number, to: number, total: number) => string;
  page: (page: number, pages: number) => string;
  sortBy: (column: string) => string;
  sortedAscending: (column: string) => string;
  sortedDescending: (column: string) => string;
  sortCleared: string;
};

export const defaultMarkdownLabels: MarkdownLabels = {
  copied: "Copied",
  copyCode: "Copy code",
  copyDiagram: "Copy diagram source",
  table: "Table",
  row: "Row",
  noRows: "No rows",
  copyRows: "Copy rows",
  downloadCsv: "Download CSV",
  expandTable: "Expand table",
  closeTable: "Close table",
  previousPage: "Previous page",
  nextPage: "Next page",
  rowCount: (count) => `${count} ${count === 1 ? "row" : "rows"}`,
  rowRange: (from, to, total) => `${from}–${to} of ${total} rows`,
  page: (page, pages) => `Page ${page} of ${pages}`,
  sortBy: (column) => `Sort by ${column}`,
  sortedAscending: (column) => `Sorted by ${column}, ascending`,
  sortedDescending: (column) => `Sorted by ${column}, descending`,
  sortCleared: "Sort cleared",
};

export const MarkdownLabelsContext = createContext<MarkdownLabels>(defaultMarkdownLabels);
