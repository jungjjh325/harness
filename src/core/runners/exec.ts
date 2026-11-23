import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
}

/**
 * harness.yaml에 적힌 명령 문자열을 그대로 실행한다. 다른 문자열을 이어 붙이지 않는다.
 * cwd는 대상 프로젝트 디렉터리. 기본 타임아웃 5분.
 */
export function execCommand(command: string, cwd: string, timeoutMs = 300000): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      env: { ...process.env, CI: "1", FORCE_COLOR: "0", NO_COLOR: "1" },
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid && process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        /* 이미 종료 */
      }
    }, timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, exitCode: code, timedOut });
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ stdout, stderr: stderr + String(e), exitCode: null, timedOut });
    });
  });
}

export function writeRawLog(cwd: string, logPath: string, command: string, r: ExecResult): void {
  const abs = path.join(cwd, logPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const body = [
    `$ ${command}`,
    `exit: ${r.exitCode}${r.timedOut ? " (timeout)" : ""}`,
    "--- stdout ---",
    r.stdout,
    "--- stderr ---",
    r.stderr,
  ].join("\n");
  fs.writeFileSync(abs, body.replace(/\r\n/g, "\n"));
}

/** 앞쪽 줄 사이에 붙은 연속 주석 줄(데코레이터는 건너뜀)을 모은다 */
export function commentsAbove(
  lines: string[],
  idx: number,
  commentRe: RegExp,
  skipRe?: RegExp,
): string {
  const out: string[] = [];
  for (let i = idx - 1; i >= 0; i--) {
    const l = lines[i].trim();
    if (commentRe.test(l)) out.unshift(l);
    else if (skipRe && skipRe.test(l)) continue;
    else break;
  }
  return out.join("\n");
}
