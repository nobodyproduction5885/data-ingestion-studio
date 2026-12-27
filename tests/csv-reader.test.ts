import { describe, expect, it } from "vitest";
import { parseCsvRows } from "../src/core/csv";
import { parseInput } from "../src/core/parser";
import { getProfile } from "../src/core/profiles";

const profile = getProfile("prompt-vault-prompt");

describe("bounded CSV parsing", () => {
  it("parses commas, escaped quotes, and embedded newlines without data loss", () => {
    expect(
      parseCsvRows('namespace,slug,title,body\nsample,alpha,"Quoted, title","first line\n""second"" line"'),
    ).toEqual([
      ["namespace", "slug", "title", "body"],
      ["sample", "alpha", "Quoted, title", 'first line\n"second" line'],
    ]);
  });

  it("accepts CRLF and BOM without introducing a key", () => {
    expect(parseCsvRows("\uFEFFone,two\r\n1,2\r\n")).toEqual([
      ["one", "two"],
      ["1", "2"],
    ]);
  });

  it("rejects unclosed quotes and wrong record widths", () => {
    expect(() => parseCsvRows('a,b\n"unterminated,b')).toThrow(/unterminated/);
    expect(() => parseCsvRows("a,b\n1,2,3")).toThrow(/same number of columns/);
    expect(() => parseCsvRows('a,b\n"one"oops,two')).toThrow(/after a closing quote/);
  });

  it("refuses ambiguous headers and prototype pollution keys", () => {
    expect(() => parseCsvRows("namespace, namespace \na,b")).toThrow(/duplicate/);
    expect(() => parseCsvRows("__proto__,name\nbad,thing")).toThrow(/unsafe/);
    expect(() => parseCsvRows("constructor,name\nbad,thing")).toThrow(/unsafe/);
  });

  it("preserves identifiers that would be mangled by numeric coercion", () => {
    const input = parseInput(
      "namespace,slug,title,body,semanticVersion\nsample,00012,Example title,An adequate reusable prompt body,9007199254740993",
      profile,
      "csv",
    );
    expect(input.pack.records[0].data.slug).toBe("00012");
    expect(input.pack.records[0].data.semanticVersion).toBe("9007199254740993");
  });

  it("bounds headers, fields, rows, and columns", () => {
    expect(() => parseCsvRows("a".repeat(129) + "\nx")).toThrow(/header/);
    expect(() => parseCsvRows("name\n" + "x".repeat(200_001))).toThrow(/field length/);
    expect(() => parseCsvRows(Array.from({ length: 257 }, (_, n) => "f" + n).join(",") + "\n1")).toThrow(/column/);
  });
});
