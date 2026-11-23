import { describe, it, expect } from "vitest";
import { parseSpec, extractAcIds } from "../../src/core/spec.js";
import { VALID_SPEC } from "../helpers.js";

describe("spec", () => {
  it("유효한 spec에서 AC를 추출한다", () => {
    const { spec, issues } = parseSpec(VALID_SPEC);
    expect(issues).toEqual([]);
    expect(spec.title).toBe("사용자 로그인");
    expect(spec.nonGoals).toEqual(["소셜 로그인"]);
    expect(spec.acs.map((a) => a.id)).toEqual(["AC-001", "AC-002"]);
    expect(spec.acs[0]).toMatchObject({
      line: 10,
      given: "가입된 사용자",
      then: "토큰을 반환한다",
    });
  });

  it("Then이 빠지면 AC 줄 번호로 오류", () => {
    const text = VALID_SPEC.replace("- Then: 토큰을 반환한다\n", "");
    const { issues } = parseSpec(text);
    expect(issues).toEqual([
      expect.objectContaining({ line: 10, message: expect.stringContaining("Then") }),
    ]);
  });

  it("AC 헤딩 형식이 틀리면 해당 줄에서 오류", () => {
    const text = VALID_SPEC.replace("### AC-002: 틀린", "### AC-2 틀린");
    const { issues } = parseSpec(text);
    expect(issues[0]).toMatchObject({ severity: "error", line: 15 });
  });

  it("중복 AC ID, 순서 오류를 잡는다", () => {
    const dup = parseSpec(VALID_SPEC.replace("AC-002", "AC-001"));
    expect(dup.issues.some((i) => /중복/.test(i.message) && i.line === 15)).toBe(true);
    const order = parseSpec(
      VALID_SPEC.replace("- Given: 가입된 사용자\n- When: 올바른", "- When: 올바른").replace(
        "로그인\n- Then: 토큰",
        "로그인\n- Given: 가입된 사용자\n- Then: 토큰",
      ),
    );
    expect(order.issues.some((i) => /순서/.test(i.message))).toBe(true);
  });

  it("Non-goals와 완료 조건 섹션이 필수다", () => {
    const { issues } = parseSpec("# 제목\n\n## 배경\n내용\n");
    const msgs = issues.map((i) => i.message).join("\n");
    expect(msgs).toContain("범위 밖");
    expect(msgs).toContain("완료 조건");
  });

  it("extractAcIds는 문자열과 파이썬 식별자에서 AC ID를 찾는다", () => {
    expect(extractAcIds("AC-001: x, AC-002 and AC-001")).toEqual(["AC-001", "AC-002"]);
    expect(extractAcIds("test_ac_003_login", { identifiers: true })).toEqual(["AC-003"]);
    expect(extractAcIds("test_ac003_login", { identifiers: true })).toEqual(["AC-003"]);
    expect(extractAcIds("test_back_001", { identifiers: true })).toEqual([]);
  });
});
