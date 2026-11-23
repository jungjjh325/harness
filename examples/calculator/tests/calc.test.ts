import { it, expect } from "vitest";
import { add } from "../src/calc";

it("add는 두 수를 더한다", () => {
  expect(add(1, 2)).toBe(3);
});
