import { describe, expect, it } from "vitest";
import { evaluate, formatResult } from "../src/test/calcEngine";

describe("calculator", () => {
  it("follows the order of operations", () => {
    expect(evaluate("2+3*4")).toBe(14);
    expect(evaluate("(2+3)*4")).toBe(20);
    expect(evaluate("10-4-3")).toBe(3);
    expect(evaluate("2^3^2")).toBe(512);
    // a pocket calculator reads "-2" as the number minus two, then squares it
    expect(evaluate("-2^2")).toBe(4);
  });

  it("handles unary minus, percent and square roots", () => {
    expect(evaluate("-5+2")).toBe(-3);
    expect(evaluate("50%")).toBe(0.5);
    expect(evaluate("200*10%")).toBe(20);
    expect(evaluate("sqrt(16)+1")).toBe(5);
    expect(evaluate("sqrt(2*8)")).toBe(4);
  });

  it("accepts the symbols on the keypad", () => {
    expect(evaluate("6×7")).toBe(42);
    expect(evaluate("9÷3")).toBe(3);
    expect(evaluate("9−3")).toBe(6);
  });

  it("returns null (shown as Error) instead of crashing", () => {
    for (const bad of ["", "1/0", "2+", "(1+2", "1+2)", "sqrt(-4)", "sqrt 4", "1..2", "abc", "2**3", "alert(1)", "1.2.3+1"]) expect(evaluate(bad), bad).toBeNull();
  });

  it("cannot run code: only digits and operators are accepted", () => {
    expect(evaluate("process.exit()")).toBeNull();
    expect(evaluate("constructor")).toBeNull();
    expect(evaluate("1;2")).toBeNull();
  });

  it("hides floating-point noise", () => {
    expect(formatResult(evaluate("0.1+0.2")!)).toBe("0.3");
    expect(formatResult(evaluate("1/3")!)).toBe("0.3333333333");
    expect(formatResult(1e21)).toBe("1e+21");
  });
});
