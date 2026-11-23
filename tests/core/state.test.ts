import { describe, it, expect } from "vitest";
import fs from "node:fs";
import {
  initialState,
  parseState,
  readState,
  writeState,
  statePath,
} from "../../src/core/state.js";
import { tmpDir } from "../helpers.js";

describe("state", () => {
  it("쓰고 다시 읽으면 같다(원자적 쓰기, 임시 파일 남지 않음)", () => {
    const root = tmpDir();
    const s = initialState("F-001-user-login");
    writeState(root, s);
    expect(readState(root, s.featureId)).toEqual(s);
    const dir = statePath(root, s.featureId).replace(/state\.json$/, "");
    expect(fs.readdirSync(dir)).toEqual(["state.json"]);
  });

  it("손상된 JSON은 명확한 오류로 중단한다", () => {
    expect(() => parseState("{oops")).toThrow(/올바른 JSON이 아닙니다/);
  });

  it("스키마 위반은 필드 경로와 함께 거부한다", () => {
    const bad = { ...initialState("F-001"), phase: "flying" };
    expect(() => parseState(JSON.stringify(bad))).toThrow(/스키마 오류/);
    try {
      parseState(JSON.stringify(bad));
    } catch (e) {
      expect((e as { issues: { message: string }[] }).issues[0].message).toContain("phase");
    }
  });

  it("phase와 blocked 정보가 어긋나면 거부한다", () => {
    const bad = { ...initialState("F-001"), phase: "blocked" };
    expect(() => parseState(JSON.stringify(bad))).toThrow();
  });
});
