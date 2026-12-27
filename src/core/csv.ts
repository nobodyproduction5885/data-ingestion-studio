import { normalizeWhitespace } from "./canonical";

// Current candidate input is capped at 5 MB; additional row/field caps bound parsing.
const MAX_CSV_ROWS = 10_001; // one header plus 10,000 candidate records
const MAX_CSV_COLUMNS = 256;
const MAX_CSV_FIELD_CHARS = 200_000;
const MAX_CSV_HEADER_CHARS = 128;
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function validateColumnHeaders(headers: string[]): string[] {
  if (!headers.length || headers.length > MAX_CSV_COLUMNS)
    throw new Error("Delimited input has an invalid column count.");
  const normalized = headers.map(normalizeWhitespace);
  const seen = new Set<string>();
  for (const name of normalized) {
    if (!name || name.length > MAX_CSV_HEADER_CHARS || UNSAFE_KEYS.has(name)) {
      throw new Error("Delimited input contains an empty, unsafe, or oversized header.");
    }
    if (seen.has(name)) throw new Error("Delimited input contains duplicate normalized headers.");
    seen.add(name);
  }
  return normalized;
}

/** Strict CSV parser: quoted delimiters, embedded newlines and escaped double quotes. */
export function parseCsvRows(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let state: "start" | "bare" | "quoted" | "closed" = "start";
  const text = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");

  const cellEnd = () => {
    if (row.length >= MAX_CSV_COLUMNS) throw new Error("CSV column limit exceeded.");
    row.push(cell);
    cell = "";
    state = "start";
  };
  const rowEnd = () => {
    if (row.length === 1 && row[0].trim().length === 0) {
      row = [];
      return;
    }
    if (rows.length >= MAX_CSV_ROWS) throw new Error("CSV row limit exceeded.");
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (state === "quoted") {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          state = "closed";
        }
      } else {
        cell += c;
      }
    } else if (c === ",") {
      cellEnd();
    } else if (c === "\n") {
      cellEnd();
      rowEnd();
    } else if (c === '"' && state === "start") {
      state = "quoted";
    } else if (c === '"' || state === "closed") {
      throw new Error("CSV contains an unexpected quote or characters after a closing quote.");
    } else {
      state = "bare";
      cell += c;
    }
    if (cell.length > MAX_CSV_FIELD_CHARS) throw new Error("CSV field length limit exceeded.");
  }
  if (state === "quoted") throw new Error("CSV contains an unterminated quoted field.");
  if (row.length || cell.length || state !== "start") {
    cellEnd();
    rowEnd();
  }
  if (rows.length < 2) throw new Error("CSV input needs a header and at least one record.");
  const width = rows[0].length;
  validateColumnHeaders(rows[0]);
  if (rows.some((candidate) => candidate.length !== width)) {
    throw new Error("CSV records must have the same number of columns as the header.");
  }
  return rows;
}
