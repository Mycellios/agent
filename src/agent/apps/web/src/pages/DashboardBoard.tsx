import { useLingui } from "@lingui/react/macro";
import {
  boardChart,
  boardComparison,
  boardNumberOptions,
  boardProgress,
  boardRows,
  boardTable,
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
import { ArrowDown, ArrowDownUp, ArrowUp, ChevronDown, Download, Search } from "lucide-react";
import { Fragment, type Ref, useId, useImperativeHandle, useMemo, useState } from "react";
import { DashboardBoardPrint, PrintChart, PrintTable } from "./DashboardBoardPrint";
import { DashboardChart } from "./DashboardChart";

import "./dashboard-board.css";

type Dataset = DashboardBoardSpec["datasets"][number];
type Cell = Dataset["rows"][number][number];
type Sort = { column: string; direction: "ascending" | "descending" };

type BoardCriteria = { search: string; filters: Map<string, string> };

// A report's live data object scopes its criteria to that version and browser memory.
const boardCriteria = new WeakMap<DashboardBoardSpec, BoardCriteria>();

const PAGE_SIZE = 20;
// Prefix actual option values so the "all" option never collides with a data value.
const ALL_VALUES = "";

export function DashboardBoard({
  board,
  report,
  printRef,
}: {
  board: DashboardBoardSpec;
  report?: { title: string; createdAt: string };
  printRef?: Ref<() => void>;
}) {
  const [printing, setPrinting] = useState(false);
  const [orders, setOrders] = useState<Record<number, Sort>>({});
  useImperativeHandle(printRef, () => () => setPrinting(true), []);
  const { t, i18n } = useLingui();
  const [{ search, filters }, setCriteria] = useState<BoardCriteria>(
    () =>
      boardCriteria.get(board) ?? {
        search: "",
        filters: new Map(
          board.filterOptions?.flatMap(({ field, initial }) =>
            initial === undefined ? [] : [[field, initial] as const],
          ),
        ),
      },
  );
  const [showFilters, setShowFilters] = useState(false);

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
      const option = board.filterOptions?.find((item) => item.field === field);
      const mode = option?.mode ?? "select";
      const values = new Set<string>();
      if (mode === "select") {
        for (const dataset of board.datasets) {
          const column = dataset.columns.indexOf(field);
          if (column < 0) continue;
          for (const row of dataset.rows) {
            const cell = row[column];
            if (cell != null) values.add(String(cell));
          }
        }
      }
      return {
        field,
        label: option?.label ?? field,
        mode,
        values: Array.from(values).sort(collator.compare),
      };
    });
  }, [board.datasets, board.filters, board.filterOptions, collator]);
  const activeFilters = useMemo(
    () => new Map(Array.from(filters).filter(([field]) => board.filters.includes(field))),
    [board.filters, filters],
  );
  const datasets = useMemo(
    () =>
      new Map(
        board.datasets.map((dataset) => [
          dataset.name,
          { ...dataset, rows: boardRows(dataset, search, activeFilters, board.filterOptions) },
        ]),
      ),
    [board.datasets, board.filterOptions, search, activeFilters],
  );
  const dataWidgets = board.widgets.filter((widget) => widget.kind !== "text");
  const showEmpty =
    dataWidgets.length > 0 &&
    !dataWidgets.some((widget) => datasets.get(widget.dataset)?.rows.length);
  const canClear = Boolean(search || activeFilters.size);
  const searchLabel = t`Search board data`;
  const noResults = t`No results`;

  function widgets(print: boolean) {
    return board.widgets.map((widget, index) => {
      if (showEmpty && widget.kind !== "text") return null;
      const dataset = datasets.get(widget.dataset);
      if (!dataset) return null;
      return (
        <BoardWidgetView
          key={JSON.stringify([index, widget.dataset, widget.kind])}
          dataset={dataset}
          widget={widget}
          theme={board.theme}
          number={number}
          locale={locale}
          collator={collator}
          print={print}
          sort={orders[index]}
          setSort={(sort) => setOrders((current) => ({ ...current, [index]: sort }))}
        />
      );
    });
  }

  return (
    <div className="dashboard-board" data-board-theme={board.theme}>
      <div className="board-toolbar" data-filters-expanded={showFilters}>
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
        {options.map(({ field, label, mode, values }, index) => {
          const selected = activeFilters.get(field);
          return (
            <Fragment key={field}>
              {index === 1 && (
                <Button
                  type="button"
                  variant="ghost"
                  className="board-filter-toggle"
                  aria-expanded={showFilters}
                  onClick={() => setShowFilters((shown) => !shown)}
                >
                  {showFilters ? t`Fewer filters` : t`More filters`}
                  <ChevronDown aria-hidden="true" />
                </Button>
              )}
              <div className="board-filter" data-collapsible={index > 0 && selected === undefined}>
                <BoardFilter
                  label={label}
                  mode={mode}
                  values={values}
                  value={selected}
                  onChange={(value) => {
                    const next = new Map(filters);
                    if (value === undefined) next.delete(field);
                    else next.set(field, value);
                    updateCriteria({ search, filters: next });
                  }}
                />
              </div>
            </Fragment>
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

      {showEmpty && (
        <p className="board-empty board-surface" role="status">
          {noResults}
        </p>
      )}
      <div className="board-grid">{widgets(false)}</div>
      {printing && report && (
        <DashboardBoardPrint
          title={report.title}
          date={new Date(report.createdAt).toLocaleString(locale)}
          onFinish={setPrinting}
        >
          {search && (
            <p>
              <strong>{searchLabel}</strong> · {search}
            </p>
          )}
          {options.map(({ field, label }) => {
            const value = activeFilters.get(field);
            return value === undefined ? null : (
              <p key={field}>
                <strong>{label}</strong> · {value || t`Empty value`}
              </p>
            );
          })}
          {showEmpty && <p>{noResults}</p>}
          {widgets(true)}
        </DashboardBoardPrint>
      )}
    </div>
  );
}

function BoardFilter({
  label,
  mode,
  values,
  value,
  onChange,
}: {
  label: string;
  mode: "select" | "search";
  values: string[];
  value?: string;
  onChange: (value: string | undefined) => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const all = t`All values`;
  const empty = t`Empty value`;
  return (
    <>
      <label htmlFor={id}>{label}</label>
      {mode === "search" ? (
        <Input
          id={id}
          type="search"
          autoComplete="off"
          value={value ?? ""}
          onChange={(event) => onChange(event.currentTarget.value || undefined)}
        />
      ) : (
        <Select
          value={value === undefined ? ALL_VALUES : ":" + value}
          onValueChange={(next) => {
            if (next !== null) onChange(next === ALL_VALUES ? undefined : next.slice(1));
          }}
        >
          <SelectTrigger id={id} className="board-filter-trigger">
            <SelectValue>{value === undefined ? all : value || empty}</SelectValue>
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
      )}
    </>
  );
}

function BoardWidgetView({
  dataset,
  widget,
  theme,
  number,
  locale,
  collator,
  print,
  sort,
  setSort,
}: {
  dataset: Dataset;
  widget: BoardWidget;
  theme?: DashboardBoardSpec["theme"];
  number: Intl.NumberFormat;
  locale: string;
  collator: Intl.Collator;
  print: boolean;
  sort?: Sort;
  setSort: (sort: Sort) => void;
}) {
  const { t } = useLingui();
  const titleId = useId();
  const numberOptions = boardNumberOptions(widget);
  const formatted = new Intl.NumberFormat(locale, numberOptions);
  const chart = widget.kind === "chart" ? boardChart(dataset, widget) : null;
  const table = useMemo(
    () => (widget.kind === "table" ? boardTable(dataset, widget) : null),
    [dataset, widget],
  );
  const value = widget.kind === "metric" ? boardValue(dataset, widget) : null;
  const comparison = widget.kind === "metric" ? boardComparison(dataset, widget) : null;
  const progress = widget.kind === "progress" ? boardProgress(dataset, widget) : null;
  const withUnit = (amount: string) => (widget.unit ? amount + " " + widget.unit : amount);
  const formatValue = (amount: number) => withUnit(formatted.format(amount));
  const noData = t`No data`;

  return (
    <section
      className="board-surface board-widget"
      data-kind={widget.kind}
      data-width={widget.width}
      aria-labelledby={titleId}
    >
      <h3 id={titleId}>{widget.title}</h3>
      {widget.kind === "metric" && (
        <>
          <BoardValue value={value} formatValue={formatValue} />
          {comparison && (
            <BoardChange
              comparison={comparison}
              label={
                widget.changeLabel ??
                (widget.compare === "previous" ? t`vs. previous` : t`vs. reference`)
              }
              lowerIsBetter={widget.lowerIsBetter}
              locale={locale}
              numberOptions={numberOptions}
              formatValue={formatValue}
              withUnit={withUnit}
            />
          )}
        </>
      )}
      {progress &&
        (progress.length ? (
          <div className="board-progress">
            {progress.map(({ label, value, target }, index) => (
              <BoardProgress
                key={index}
                titleId={titleId}
                label={label}
                value={value}
                target={target}
                formatValue={formatValue}
              />
            ))}
          </div>
        ) : (
          <p className="board-widget-empty">{noData}</p>
        ))}
      {widget.kind === "text" && widget.body && <p className="board-text">{widget.body}</p>}
      {widget.kind === "chart" &&
        (chart?.points.length ? (
          print ? (
            <PrintChart chart={chart} widget={widget} number={formatted} />
          ) : (
            <DashboardChart chart={chart} title={widget.title} options={widget} theme={theme} />
          )
        ) : (
          <p className="board-widget-empty">{noData}</p>
        ))}
      {table && (
        <BoardTable
          dataset={table}
          print={print}
          sort={sort}
          setSort={setSort}
          titleId={titleId}
          collator={collator}
          number={number}
          cellNumber={formatted}
          sortBy={widget.sortBy}
          descending={widget.descending}
        />
      )}
      {widget.caption && <p className="board-caption">{widget.caption}</p>}
    </section>
  );
}

function BoardValue({
  value,
  formatValue,
}: {
  value: number | null;
  formatValue: (value: number) => string;
}) {
  const { t } = useLingui();
  return (
    <p className="board-value">
      {value === null ? (
        <>
          <span aria-hidden="true">—</span>
          <span className="sr-only">{t`No data`}</span>
        </>
      ) : (
        formatValue(value)
      )}
    </p>
  );
}

function BoardChange({
  comparison,
  label,
  lowerIsBetter,
  locale,
  numberOptions,
  formatValue,
  withUnit,
}: {
  comparison: NonNullable<ReturnType<typeof boardComparison>>;
  label: string;
  lowerIsBetter?: boolean;
  locale: string;
  numberOptions: Intl.NumberFormatOptions;
  formatValue: (value: number) => string;
  withUnit: (amount: string) => string;
}) {
  const { t } = useLingui();
  const { baseline, delta, percent } = comparison;
  const number = new Intl.NumberFormat(locale, { ...numberOptions, signDisplay: "exceptZero" });
  const percentage = new Intl.NumberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 2,
    signDisplay: "exceptZero",
  });
  const trend = lowerIsBetter ? -delta : delta;
  const meaning = trend > 0 ? t`Improved` : trend < 0 ? t`Worsened` : t`No change`;
  return (
    <div className="board-change">
      <p className="board-change-values" data-trend={Math.sign(trend)}>
        <span className="sr-only">{meaning} </span>
        <span>{withUnit(number.format(delta))}</span>
        {percent !== null && <span>({percentage.format(percent / 100)})</span>}
      </p>
      <p>
        {label} {formatValue(baseline)}
      </p>
    </div>
  );
}

function BoardProgress({
  titleId,
  label,
  value,
  target,
  formatValue,
}: {
  titleId: string;
  label: string;
  value: number | null;
  target: number | null;
  formatValue: (value: number) => string;
}) {
  const { t } = useLingui();
  const labelId = useId();
  const goalId = useId();
  const goal = target === null ? null : formatValue(target);
  return (
    <div className="board-goal">
      {label && (
        <p className="board-goal-label" id={labelId}>
          {label}
        </p>
      )}
      <BoardValue value={value} formatValue={formatValue} />
      {value !== null && target !== null && target > 0 && (
        <progress
          aria-labelledby={label ? titleId + " " + labelId : titleId}
          aria-describedby={goalId}
          aria-valuetext={formatValue(value)}
          max={target}
          value={Math.max(0, Math.min(target, value))}
        />
      )}
      <p id={goalId}>{goal === null ? t`No target` : t`Target: ${goal}`}</p>
    </div>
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
  cellNumber,
  print,
  sort,
  setSort,
  sortBy,
  descending,
}: {
  dataset: Dataset;
  titleId: string;
  collator: Intl.Collator;
  print: boolean;
  sort?: Sort;
  setSort: (sort: Sort) => void;
  number: Intl.NumberFormat;
  cellNumber: Intl.NumberFormat;
  sortBy?: string;
  descending?: boolean;
}) {
  const { t } = useLingui();
  const [pagination, setPagination] = useState({ rows: dataset.rows, index: 0 });
  // A new result set starts at the first page and preserves the chosen sort column.
  const page = pagination.rows === dataset.rows ? pagination.index : 0;
  const order = sort && dataset.columns.includes(sort.column) ? sort : undefined;
  const rows = useMemo(() => {
    if (!order) return dataset.rows;
    const column = dataset.columns.indexOf(order.column);
    return [...dataset.rows].sort((left, right) => {
      const a = left[column];
      const b = right[column];
      if (a == null) return b == null ? 0 : 1;
      if (b == null) return -1;
      const result = compareCells(a, b, collator);
      return order.direction === "ascending" ? result : -result;
    });
  }, [dataset.columns, dataset.rows, order, collator]);
  const offset = page * PAGE_SIZE;
  const total = number.format(rows.length);
  const first = number.format(offset + 1);
  const last = number.format(Math.min(rows.length, offset + PAGE_SIZE));

  if (!rows.length) return <p className="board-widget-empty">{t`No results`}</p>;

  if (print) {
    return <PrintTable columns={dataset.columns} rows={rows} number={cellNumber} />;
  }

  const previous = t`Previous page`;
  const next = t`Next page`;
  const reportedDirection = descending ? "descending" : "ascending";
  return (
    <>
      <Table className="board-table" aria-labelledby={titleId}>
        <TableHeader>
          <TableRow>
            {dataset.columns.map((column) => {
              const direction = order
                ? column === order.column
                  ? order.direction
                  : undefined
                : column === sortBy
                  ? reportedDirection
                  : undefined;
              const Icon =
                direction === "ascending" ? ArrowUp : direction ? ArrowDown : ArrowDownUp;
              return (
                <TableHead key={column} scope="col" aria-sort={direction}>
                  <Button
                    type="button"
                    variant="ghost"
                    className="board-sort"
                    onClick={() => {
                      setSort({
                        column,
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
                    <span>
                      {typeof cell === "number" ? cellNumber.format(cell) : (cell ?? "—")}
                    </span>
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
