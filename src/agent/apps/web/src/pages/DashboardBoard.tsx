import { useLingui } from "@lingui/react/macro";
import {
  boardChart,
  boardRows,
  boardValue,
  type BoardWidget,
  type DashboardBoardSpec,
} from "@mycellios/contracts";
import {
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mycellios/ui-web";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@mycellios/ui-web/components/ui/table";
import { ArrowDown, ArrowDownUp, ArrowUp, Download, Search } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { DashboardChart } from "./DashboardChart";

import "./dashboard-board.css";

type Dataset = DashboardBoardSpec["datasets"][number];
type Cell = Dataset["rows"][number][number];
type Sort = { column: number; direction: "ascending" | "descending" };

type BoardCriteria = { search: string; filters: Map<string, string> };

// A report's live data object scopes its criteria to that version and browser memory.
const boardCriteria = new WeakMap<DashboardBoardSpec, BoardCriteria>();

const PAGE_SIZE = 20;
// Prefix actual option values so the "all" option never collides with a data value.
const ALL_VALUES = "";

export function DashboardBoard({ board }: { board: DashboardBoardSpec }) {
  const { t, i18n } = useLingui();
  const [{ search, filters }, setCriteria] = useState<BoardCriteria>(
    () => boardCriteria.get(board) ?? { search: "", filters: new Map() },
  );

  function updateCriteria(criteria: BoardCriteria) {
    boardCriteria.set(board, criteria);
    setCriteria(criteria);
  }
  const locale = i18n.locale || "en";
  const collator = useMemo(() => new Intl.Collator(locale, { numeric: true }), [locale]);
  const number = useMemo(
    () => new Intl.NumberFormat(locale, { maximumSignificantDigits: 15 }),
    [locale],
  );

  const options = useMemo(() => {
    return board.filters.map((field) => {
      const values = new Set<string>();
      for (const dataset of board.datasets) {
        const column = dataset.columns.indexOf(field);
        if (column < 0) continue;
        for (const row of dataset.rows) {
          const cell = row[column];
          if (cell != null) values.add(String(cell));
        }
      }
      return { field, values: Array.from(values).sort(collator.compare) };
    });
  }, [board.datasets, board.filters, collator]);
  const activeFilters = useMemo(
    () => new Map(Array.from(filters).filter(([field]) => board.filters.includes(field))),
    [board.filters, filters],
  );
  const datasets = useMemo(
    () =>
      new Map(
        board.datasets.map((dataset) => [
          dataset.name,
          { ...dataset, rows: boardRows(dataset, search, activeFilters) },
        ]),
      ),
    [board.datasets, search, activeFilters],
  );
  const hasRows = board.widgets.some((widget) => datasets.get(widget.dataset)?.rows.length);
  const canClear = Boolean(search || activeFilters.size);
  const searchLabel = t`Search board data`;
  const noResults = t`No results`;

  return (
    <div className="dashboard-board">
      <div className="board-toolbar">
        <div className="board-search">
          <Search aria-hidden="true" />
          <Input
            type="search"
            aria-label={searchLabel}
            placeholder={searchLabel}
            autoComplete="off"
            value={search}
            onChange={(event) => updateCriteria({ search: event.currentTarget.value, filters })}
          />
        </div>
        {options.map(({ field, values }) => {
          const selected = activeFilters.get(field);
          return (
            <BoardFilter
              key={field}
              field={field}
              values={values}
              value={selected === undefined ? ALL_VALUES : ":" + selected}
              onChange={(value) => {
                const next = new Map(filters);
                if (value === ALL_VALUES) next.delete(field);
                else next.set(field, value.slice(1));
                updateCriteria({ search, filters: next });
              }}
            />
          );
        })}
        <Button
          type="button"
          variant="ghost"
          className="board-clear"
          aria-disabled={!canClear}
          onClick={() => {
            if (!canClear) return;
            updateCriteria({ search: "", filters: new Map() });
          }}
        >
          {t`Clear filters`}
        </Button>
      </div>

      {!hasRows ? (
        <p className="board-empty board-surface" role="status">
          {noResults}
        </p>
      ) : (
        <div className="board-grid">
          {board.widgets.map((widget, index) => {
            const dataset = datasets.get(widget.dataset);
            if (!dataset) return null;
            return (
              <BoardWidgetView
                key={JSON.stringify([index, widget.dataset, widget.kind])}
                dataset={dataset}
                widget={widget}
                number={number}
                collator={collator}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

function BoardFilter({
  field,
  values,
  value,
  onChange,
}: {
  field: string;
  values: string[];
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const all = t`All values`;
  const empty = t`Empty value`;
  return (
    <div className="board-filter">
      <label htmlFor={id}>{field}</label>
      <Select value={value} onValueChange={(next) => next !== null && onChange(next)}>
        <SelectTrigger id={id} className="board-filter-trigger">
          <SelectValue>{value === ALL_VALUES ? all : value.slice(1) || empty}</SelectValue>
        </SelectTrigger>
        <SelectContent align="start" alignItemWithTrigger={false}>
          <SelectItem value={ALL_VALUES}>{all}</SelectItem>
          {values.map((option) => (
            <SelectItem key={option} value={":" + option}>
              {option || empty}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function BoardWidgetView({
  dataset,
  widget,
  number,
  collator,
}: {
  dataset: Dataset;
  widget: BoardWidget;
  number: Intl.NumberFormat;
  collator: Intl.Collator;
}) {
  const { t } = useLingui();
  const titleId = useId();
  const goalId = useId();
  const summary = widget.kind === "metric" || widget.kind === "progress";
  const chart = widget.kind === "chart" ? boardChart(dataset, widget) : null;
  const value = summary ? boardValue(dataset, widget) : null;
  const target = widget.kind === "progress" ? widget.target : undefined;
  const withUnit = (amount: number) =>
    widget.unit ? number.format(amount) + " " + widget.unit : number.format(amount);
  const goal = target === undefined ? undefined : withUnit(target);

  return (
    <section
      className="board-surface board-widget"
      data-kind={widget.kind}
      aria-labelledby={titleId}
    >
      <h3 id={titleId}>{widget.title}</h3>
      {summary && (
        <>
          <p className="board-value">
            {value === null ? (
              <>
                <span aria-hidden="true">—</span>
                <span className="sr-only">{t`No data`}</span>
              </>
            ) : withUnit(value)}
          </p>
          {target !== undefined && target > 0 && goal !== undefined && (
            <div className="board-goal">
              {value !== null && (
                <progress
                  aria-labelledby={titleId}
                  aria-describedby={goalId}
                  aria-valuetext={withUnit(value)}
                  max={target}
                  value={Math.max(0, Math.min(target, value))}
                />
              )}
              <p id={goalId}>{t`Target: ${goal}`}</p>
            </div>
          )}
        </>
      )}
      {widget.kind === "chart" &&
        (chart?.points.length ? (
          <DashboardChart chart={chart} title={widget.title} />
        ) : (
          <p className="board-widget-empty">{t`No data`}</p>
        ))}
      {widget.kind === "table" && (
        <BoardTable dataset={dataset} titleId={titleId} collator={collator} number={number} />
      )}
    </section>
  );
}

function compareCells(a: Cell, b: Cell, collator: Intl.Collator) {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "string" && typeof b === "string") return collator.compare(a, b);
  return typeof a === "number" ? -1 : 1;
}

function BoardTable({
  dataset,
  titleId,
  collator,
  number,
}: {
  dataset: Dataset;
  titleId: string;
  collator: Intl.Collator;
  number: Intl.NumberFormat;
}) {
  const { t } = useLingui();
  const [sort, setSort] = useState<Sort>();
  const [pagination, setPagination] = useState({ rows: dataset.rows, index: 0 });
  // A new result set starts at the first page and preserves the chosen sort column.
  const page = pagination.rows === dataset.rows ? pagination.index : 0;
  const order = sort && sort.column < dataset.columns.length ? sort : undefined;
  const rows = useMemo(() => {
    if (!order) return dataset.rows;
    return [...dataset.rows].sort((left, right) => {
      const a = left[order.column];
      const b = right[order.column];
      if (a == null) return b == null ? 0 : 1;
      if (b == null) return -1;
      const result = compareCells(a, b, collator);
      return order.direction === "ascending" ? result : -result;
    });
  }, [dataset.rows, order, collator]);
  const offset = page * PAGE_SIZE;
  const total = number.format(rows.length);
  const first = number.format(offset + 1);
  const last = number.format(Math.min(rows.length, offset + PAGE_SIZE));

  if (!rows.length) return <p className="board-widget-empty">{t`No results`}</p>;

  const previous = t`Previous page`;
  const next = t`Next page`;
  return (
    <>
      <Table className="board-table" aria-labelledby={titleId}>
        <TableHeader>
          <TableRow>
            {dataset.columns.map((column, index) => {
              const direction = order?.column === index ? order.direction : undefined;
              const Icon = direction === "ascending" ? ArrowUp : direction ? ArrowDown : ArrowDownUp;
              return (
                <TableHead key={column} scope="col" aria-sort={direction}>
                  <Button
                    type="button"
                    variant="ghost"
                    className="board-sort"
                    onClick={() => {
                      setSort({
                        column: index,
                        direction: direction === "ascending" ? "descending" : "ascending",
                      });
                      setPagination({ rows: dataset.rows, index: 0 });
                    }}
                  >
                    <span>{column}</span>
                    <Icon aria-hidden="true" />
                  </Button>
                </TableHead>
              );
            })}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.slice(offset, offset + PAGE_SIZE).map((row, index) => (
            <TableRow key={offset + index}>
              {dataset.columns.map((column, cellIndex) => {
                const cell = row[cellIndex];
                return (
                  <TableCell key={column}>
                    <span>{typeof cell === "number" ? number.format(cell) : cell ?? "—"}</span>
                  </TableCell>
                );
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <div className="board-table-footer">
        <span role="status">{t`${first}–${last} of ${total} rows`}</span>
        <div className="board-table-actions">
          {rows.length > PAGE_SIZE && (
            <>
              <Button
                type="button"
                variant="ghost"
                disabled={page === 0}
                onClick={() => setPagination({ rows: dataset.rows, index: page - 1 })}
              >
                {previous}
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={offset + PAGE_SIZE >= rows.length}
                onClick={() => setPagination({ rows: dataset.rows, index: page + 1 })}
              >
                {next}
              </Button>
            </>
          )}
          <Button type="button" variant="outline" onClick={() => exportCsv(dataset.columns, rows)}>
            <Download aria-hidden="true" />
            {t`Export CSV`}
          </Button>
        </div>
      </div>
    </>
  );
}

function csvCell(cell: Cell) {
  if (typeof cell === "number") return String(cell);
  let value = cell ?? "";
  // Spreadsheet programs may ignore whitespace before formula markers.
  if (/^[\s\p{Cc}\p{Cf}]*[=+@＝＋＠－-]|^[\t\r\n]/u.test(value)) value = "'" + value;
  return '"' + value.replaceAll('"', '""') + '"';
}

function exportCsv(columns: string[], rows: Dataset["rows"]) {
  const lines = [columns.map(csvCell).join(",")];
  for (const row of rows) lines.push(row.map(csvCell).join(","));
  const url = URL.createObjectURL(
    new Blob(["\ufeff", lines.join("\r\n"), "\r\n"], { type: "text/csv;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = "dashboard.csv";
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
