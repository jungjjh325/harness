import type { DeclaredTest } from "../trace.js";

export interface TestResult {
  id: string;
  /** 프로젝트 루트 기준 상대경로(POSIX) */
  file: string;
  name: string;
  acIds: string[];
  status: "pass" | "fail" | "skip";
  message?: string;
}

/** 러너 결과 표준 형식. error = 실행 자체 실패(구문 오류, 수집 실패, 타임아웃 등) */
export interface RunResult {
  status: "pass" | "fail" | "error";
  tests: TestResult[];
  /** 원본 로그 저장 위치(프로젝트 루트 기준 상대경로) */
  rawLogPath: string;
  /** error일 때 사람이 읽을 수 있는 사유 */
  errors: string[];
  exitCode: number | null;
}

export interface RunOptions {
  /** 저장소 루트(절대경로). 로그·결과의 file은 여기 기준 */
  cwd: string;
  /** 명령을 실행할 폴더(cwd 기준 상대경로, harness.yaml의 project.root). 기본 "." */
  workdir?: string;
  /** 지정하면 이 파일들의 결과만 남긴다(명령에 덧붙이지 않음: 쉘 인젝션 방지) */
  files?: string[];
  /** 원본 로그를 쓸 위치(cwd 기준 상대경로) */
  logPath: string;
  timeoutMs?: number;
}

export interface Runner {
  readonly name: string;
  run(opts: RunOptions): Promise<RunResult>;
  /** 테스트 소스에서 테스트 선언과 AC ID(이름 또는 바로 위 주석)를 찾는다 */
  scanSource(file: string, content: string): DeclaredTest[];
}
