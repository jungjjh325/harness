/** 종료 코드: 0 성공, 1 검증 실패(사용자 조치 필요), 2 사용 오류, 3 내부 오류 */
export const ExitCode = {
  OK: 0,
  VALIDATION: 1,
  USAGE: 2,
  INTERNAL: 3,
} as const;
export type ExitCodeValue = (typeof ExitCode)[keyof typeof ExitCode];

export type Severity = "error" | "warning";

/** 파일 규격 검증에서 나오는 개별 지적. line은 1부터 시작. */
export interface Issue {
  severity: Severity;
  file?: string;
  line?: number;
  message: string;
}

export class HarnessError extends Error {
  constructor(
    message: string,
    public readonly exitCode: ExitCodeValue = ExitCode.VALIDATION,
    public readonly issues: Issue[] = [],
  ) {
    super(message);
    this.name = "HarnessError";
  }
}

export function hasErrors(issues: Issue[]): boolean {
  return issues.some((i) => i.severity === "error");
}

export function formatIssue(i: Issue): string {
  const loc = i.file
    ? `${i.file}${i.line ? `:${i.line}` : ""}: `
    : i.line
      ? `line ${i.line}: `
      : "";
  return `[${i.severity}] ${loc}${i.message}`;
}
