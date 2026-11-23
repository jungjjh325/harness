import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { computeLock, verifyLock, writeLock, readLock } from "../../src/core/lock.js";
import { tmpDir, write } from "../helpers.js";

describe("lock", () => {
  it("해시를 기록하고 변조/삭제를 감지한다", () => {
    const root = tmpDir();
    write(root, "tests/a.test.ts", "a\n");
    write(root, "tests/b.test.ts", "b\n");
    const lock = computeLock(root, ["tests/b.test.ts", "tests/a.test.ts"], "t");
    expect(Object.keys(lock.files)).toEqual(["tests/a.test.ts", "tests/b.test.ts"]);
    expect(verifyLock(root, lock).ok).toBe(true);

    write(root, "tests/a.test.ts", "a changed\n");
    fs.rmSync(path.join(root, "tests/b.test.ts"));
    expect(verifyLock(root, lock)).toEqual({
      ok: false,
      changed: ["tests/a.test.ts"],
      missing: ["tests/b.test.ts"],
    });
  });

  it("CRLF/LF 차이는 변경으로 보지 않는다(기기 간 이식성)", () => {
    const root = tmpDir();
    write(root, "t.py", "x = 1\ny = 2\n");
    const lock = computeLock(root, ["t.py"], "t");
    write(root, "t.py", "x = 1\r\ny = 2\r\n");
    expect(verifyLock(root, lock).ok).toBe(true);
  });

  it("없는 파일이나 프로젝트 밖 경로는 잠글 수 없다", () => {
    const root = tmpDir();
    expect(() => computeLock(root, ["nope.ts"], "t")).toThrow(/없습니다/);
    expect(() => computeLock(root, ["../x.ts"], "t")).toThrow(/프로젝트 밖/);
  });

  it("lock.json 읽기/쓰기", () => {
    const root = tmpDir();
    write(root, "a.ts", "1");
    const lock = computeLock(root, ["a.ts"], "t");
    writeLock(root, "F-001-x", lock);
    expect(readLock(root, "F-001-x")).toEqual(lock);
    expect(readLock(root, "F-002-y")).toBeNull();
  });
});
