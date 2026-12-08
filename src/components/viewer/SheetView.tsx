import { useEffect, useId, useState } from "react";
import { colName, MAX_SHEET_COLS, MAX_SHEET_ROWS, readWorkbook, TooLarge, type Sheet } from "../../lib/ooxml";
import { Centered, Status } from "./shared";
import "./OfficeView.css";

type Read = { sheets: Sheet[] } | { error: "large" | "unreadable" };

const fmt = (n: number) => n.toLocaleString("en-US");

/**
 * Story CT21: a .xlsx as a reading view: one tab per sheet, a table with
 * column letters and row numbers, each cell's stored value (a formula's
 * cached one, not computed). Not Excel's look. Values go in as React text.
 */
export default function SheetView({ data }: { data: string }) {
  const [read, setRead] = useState<Read | null>(null);
  const [at, setAt] = useState(0);
  const id = useId();

  useEffect(() => {
    let cancelled = false;
    readWorkbook(data).then(
      (sheets) => { if (!cancelled) setRead({ sheets }); },
      (e) => { if (!cancelled) setRead({ error: e instanceof TooLarge ? "large" : "unreadable" }); },
    );
    return () => { cancelled = true; };
  }, [data]);

  if (read === null) return <Centered>Loading…</Centered>;
  if ("error" in read) return <Status>{read.error === "large" ? "Too large to preview" : "Can't read this file"}</Status>;
  const { sheets } = read;
  if (sheets.length === 0) return <Status>No sheets</Status>;
  const shown = Math.min(at, sheets.length - 1);
  const sheet = sheets[shown];
  const rows = Math.min(sheet.lastRow, MAX_SHEET_ROWS);
  const cols = Math.min(sheet.lastCol, MAX_SHEET_COLS);
  const colIdx = Array.from({ length: cols }, (_, c) => c);

  return (
    <div className="office-sheet">
      <div className="office-tabs" role="tablist" aria-label="Sheets">
        {sheets.map((s, i) => (
          <button key={i} type="button" role="tab" id={`${id}-tab-${i}`} aria-selected={i === shown}
            aria-controls={`${id}-panel`} onClick={() => setAt(i)}>
            {s.name}
          </button>
        ))}
      </div>
      <div className="office-view" role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${shown}`}>
        {sheet.lastRow > rows && (
          <div className="office-view__note"><Status inline>Showing the first {fmt(rows)} rows of {fmt(sheet.lastRow)}.</Status></div>
        )}
        {sheet.lastCol > cols && (
          <div className="office-view__note"><Status inline>Showing the first {fmt(cols)} columns of {fmt(sheet.lastCol)}.</Status></div>
        )}
        {rows === 0 ? <Status>Empty sheet</Status> : (
          <table className="office-table">
            <thead>
              <tr>
                <th aria-label="Row" />
                {colIdx.map((c) => <th key={c} scope="col">{colName(c + 1)}</th>)}
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: rows }, (_, r) => (
                <tr key={r}>
                  <th scope="row">{r + 1}</th>
                  {colIdx.map((c) => <td key={c}>{sheet.cells[r]?.[c] ?? ""}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
