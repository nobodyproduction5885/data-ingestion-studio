import { describe, expect, it } from "vitest";
import { assertByteLimit, assertTextByteLimit } from "../src/core/limits";

describe("input allocation limits", () => {
  it("accepts an input exactly at the configured byte boundary", () => {
    expect(() => assertByteLimit(5_000_000, 5_000_000, "Input file")).not.toThrow();
  });

  it("rejects an oversized file before its contents are read", () => {
    expect(() => assertByteLimit(5_000_001, 5_000_000, "Input file")).toThrow(
      /Input file is 6 MB; the maximum is 5 MB/,
    );
  });

  it("rejects invalid file-size metadata", () => {
    expect(() => assertByteLimit(-1, 5_000_000, "Input file")).toThrow(/size could not be validated/);
  });

  it("measures pasted text by UTF-8 bytes rather than JavaScript code units", () => {
    expect(() => assertTextByteLimit("é", 2, "Input")).not.toThrow();
    expect(() => assertTextByteLimit("é", 1, "Input")).toThrow(/maximum/);
  });
});
