import { describe, it, expect } from "vitest";
import { initialState, type State } from "../../src/core/state.js";
import { transition, canTransition } from "../../src/core/transitions.js";
import { fixedClock } from "../helpers.js";

const ai = { actor: "ai" as const, clock: fixedClock };
const user = { actor: "user" as const, clock: fixedClock };

function at(phase: State["phase"]): State {
  return { ...initialState("F-001-x"), phase };
}

describe("transitions", () => {
  it("정상 경로를 끝까지 따라갈 수 있다", () => {
    let s = initialState("F-001-x");
    s = transition(s, "spec", ai);
    s = transition(s, "design", ai);
    s = transition(s, "design_review", ai);
    s = transition(s, "tests", user);
    s = transition(s, "tests_review", ai);
    s = transition(s, "build", user);
    s = transition(s, "verify", ai);
    s = transition(s, "build", ai);
    s = transition(s, "verify", ai);
    s = transition(s, "done", ai);
    expect(s.phase).toBe("done");
    expect(s.history).toHaveLength(10);
    expect(s.history[3]).toMatchObject({ from: "design_review", to: "tests", actor: "user" });
  });

  it("허용되지 않은 전이는 거부한다", () => {
    expect(() => transition(at("spec"), "build", ai)).toThrow(/허용되지 않은 전이/);
    expect(() => transition(at("new"), "done", user)).toThrow();
  });

  it("게이트는 AI가 통과시킬 수 없다", () => {
    expect(() => transition(at("design_review"), "tests", ai)).toThrow(/사람만/);
    expect(() => transition(at("tests_review"), "build", ai)).toThrow(/사람만/);
    expect(canTransition("tests_review", "build", "ai")).toBe(false);
  });

  it("blocked는 사유와 재개 단계를 저장하고, 사람만 해제한다", () => {
    const b = transition(at("build"), "blocked", { ...ai, blockedReason: "maxAttempts 초과" });
    expect(b.blocked).toEqual({
      reason: "maxAttempts 초과",
      resumePhase: "build",
      at: fixedClock(),
    });
    expect(() => transition(b, "build", ai)).toThrow();
    expect(() => transition(b, "verify", user)).toThrow(/build/);
    const r = transition(b, "build", user);
    expect(r.phase).toBe("build");
    expect(r.blocked).toBeNull();
  });

  it("blocked 전이에는 사유가 필요하고 done/blocked에서는 불가", () => {
    expect(() => transition(at("build"), "blocked", ai)).toThrow(/사유/);
    expect(canTransition("done", "blocked", "ai")).toBe(false);
  });

  it("원본 state를 변경하지 않는다", () => {
    const s = at("spec");
    transition(s, "design", ai);
    expect(s.phase).toBe("spec");
    expect(s.history).toEqual([]);
  });
});
