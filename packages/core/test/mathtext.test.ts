import { describe, expect, it } from "vitest";
import { hasMath, mathToPlain, splitMath } from "../src/mathtext";

describe("splitMath", () => {
  it("leaves plain text alone", () => {
    expect(splitMath("Choose the correct option.")).toEqual([{ kind: "text", value: "Choose the correct option." }]);
    expect(hasMath("Choose the correct option.")).toBe(false);
  });

  it("splits inline and display maths from text", () => {
    expect(splitMath("Solve $x^2 = 9$ now")).toEqual([
      { kind: "text", value: "Solve " },
      { kind: "inline", value: "x^2 = 9" },
      { kind: "text", value: " now" },
    ]);
    expect(splitMath("Given $$\\frac{a}{b}$$ find a")).toEqual([
      { kind: "text", value: "Given " },
      { kind: "display", value: "\\frac{a}{b}" },
      { kind: "text", value: " find a" },
    ]);
    expect(splitMath("$a$ and $b$").map((s) => s.kind)).toEqual(["inline", "text", "inline"]);
  });

  it("treats an escaped dollar as a price, not a delimiter", () => {
    expect(splitMath("It costs \\$5 and \\$6")).toEqual([{ kind: "text", value: "It costs $5 and $6" }]);
    expect(splitMath("price \\$5, value $x$")).toEqual([
      { kind: "text", value: "price $5, value " },
      { kind: "inline", value: "x" },
    ]);
  });

  it("never loses text when the content has a stray dollar sign", () => {
    expect(splitMath("only one $ here")).toEqual([{ kind: "text", value: "only one $ here" }]);
    expect(splitMath("good $x$ then bad $y")).toEqual([
      { kind: "text", value: "good " },
      { kind: "inline", value: "x" },
      { kind: "text", value: " then bad $y" },
    ]);
  });

  it("a backslash-escaped brace or dollar inside maths does not end it", () => {
    expect(splitMath("$\\{1,2\\}$")).toEqual([{ kind: "inline", value: "\\{1,2\\}" }]);
    expect(splitMath("$a \\$ b$")).toEqual([{ kind: "inline", value: "a \\$ b" }]);
  });

  it("drops empty maths", () => {
    expect(splitMath("a $$$$ b").map((s) => s.kind)).not.toContain("inline");
  });

  it("produces a readable plain-text fallback", () => {
    expect(mathToPlain("Find $\\frac{3}{4}$ of 20")).toBe("Find (3)/(4) of 20");
    expect(mathToPlain("$\\sqrt{16}$")).toBe("sqrt(16)");
  });
});
