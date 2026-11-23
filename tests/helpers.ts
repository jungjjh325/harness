import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach } from "vitest";

const dirs: string[] = [];

/** 임시 디렉터리를 만들고 테스트가 끝나면 지운다. */
export function tmpDir(prefix = "harness-test-"): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

export function write(root: string, rel: string, content: string): void {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

export const fixedClock = () => "2026-11-23T15:00:00+09:00";

export const VALID_SPEC = `# 사용자 로그인

## 배경/목표
로그인 기능.

## 범위 밖 (Non-goals)
- 소셜 로그인

## 완료 조건
### AC-001: 올바른 비밀번호로 로그인하면 토큰을 반환한다
- Given: 가입된 사용자
- When: 올바른 비밀번호로 로그인
- Then: 토큰을 반환한다

### AC-002: 틀린 비밀번호는 거부한다
- Given: 가입된 사용자
- When: 틀린 비밀번호로 로그인
- Then: 오류를 반환한다
`;

export const VALID_TASKS = `test_files:
  - tests/auth/login.test.ts

## T-001: 로그인 함수
- covers: AC-001, AC-002
- files: src/auth/login.ts
- done_when: 위 AC의 테스트가 통과한다
`;

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

/** 픽스처를 임시 디렉터리로 복사한다. vitest를 쓰도록 node_modules를 심볼릭 링크한다. */
export function copyFixture(name: string): string {
  const dst = tmpDir(`harness-${name}-`);
  fs.cpSync(path.join(REPO_ROOT, "tests", "fixtures", name), dst, { recursive: true });
  fs.symlinkSync(path.join(REPO_ROOT, "node_modules"), path.join(dst, "node_modules"), "dir");
  return dst;
}

export function fixtureFile(name: string, rel: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, "tests", "fixtures", name, rel), "utf8");
}
