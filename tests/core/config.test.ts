import { describe, it, expect } from "vitest";
import { parseConfig, loadConfig } from "../../src/core/config.js";
import { tmpDir } from "../helpers.js";
import { HarnessError } from "../../src/core/errors.js";

const OK = `version: 1
project:
  name: demo
runner: vitest
commands:
  test: "npx vitest run --reporter=json"
`;

describe("config", () => {
  it("유효한 harness.yaml을 기본값과 함께 읽는다", () => {
    const { config, issues } = parseConfig(OK);
    expect(issues).toEqual([]);
    expect(config!.build.maxAttempts).toBe(3);
    expect(config!.verify.maxReviewRounds).toBe(2);
    expect(config!.tests.dir).toBe("tests");
    expect(config!.commands.lint).toBe("");
  });

  it("잘못된 값은 줄 번호와 함께 오류를 낸다", () => {
    const { config, issues } = parseConfig(OK.replace("runner: vitest", "runner: jest"));
    expect(config).toBeNull();
    expect(issues[0].line).toBe(4);
    expect(issues[0].message).toContain("runner");
  });

  it("YAML 구문 오류도 줄 번호를 준다", () => {
    const { issues } = parseConfig("version: 1\nproject: [\n");
    expect(issues[0].severity).toBe("error");
    expect(issues[0].line).toBeGreaterThan(0);
  });

  it("파일이 없으면 init을 안내한다", () => {
    expect(() => loadConfig(tmpDir())).toThrow(/harness init/);
    try {
      loadConfig(tmpDir());
    } catch (e) {
      expect((e as HarnessError).exitCode).toBe(2);
    }
  });
});
