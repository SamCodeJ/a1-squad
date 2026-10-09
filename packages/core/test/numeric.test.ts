import { describe, expect, it } from "vitest";
import { checkNumericAnswer, parseNumber } from "../src";

describe("parseNumber", () => {
  it.each([
    ["12", 12],
    ["-3.5", -3.5],
    ["x = 3", 3],
    ["$\\frac{3}{4}$", 0.75],
    ["3/4", 0.75],
    ["25%", 25],
    ["1,250", 1250],
    ["\u22122", -2],
    ["3.2 \\times 10^{5}", 320000],
    ["12 m/s", 12],
    ["\u00bd", 0.5],
  ])("%s -> %s", (text, expected) => {
    expect(parseNumber(text)).toBeCloseTo(expected, 6);
  });
  it("returns null when there is no number", () => {
    expect(parseNumber("Lagos")).toBeNull();
    expect(parseNumber("")).toBeNull();
  });
});

describe("checkNumericAnswer", () => {
  it("matches equal answers in different notation", () => {
    expect(checkNumericAnswer("0.75", "\\frac{3}{4}")).toBe("match");
    expect(checkNumericAnswer("3", "x = 3")).toBe("match");
  });
  it("tolerates rounding up to 1%", () => {
    expect(checkNumericAnswer("3.14", "3.1416")).toBe("match");
    expect(checkNumericAnswer("100", "103")).toBe("mismatch");
  });
  it("flags a different answer", () => {
    expect(checkNumericAnswer("3", "5")).toBe("mismatch");
    expect(checkNumericAnswer("-3", "3")).toBe("mismatch");
  });
  it("is not applicable for words or when the model gave no answer", () => {
    expect(checkNumericAnswer("is", "is")).toBe("not_applicable");
    expect(checkNumericAnswer("3", undefined)).toBe("not_applicable");
    expect(checkNumericAnswer("3", "")).toBe("not_applicable");
  });
});
