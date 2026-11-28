import fs from "node:fs";
import { z } from "zod";
import { ExitCode, HarnessError } from "./errors.js";
import { featureFile } from "./paths.js";
import { writeJsonAtomic, type Clock, systemClock } from "./fsutil.js";

export const PHASES = [
  "new",
  "spec",
  "design",
  "design_review",
  "tests",
  "tests_review",
  "build",
  "verify",
  "done",
  "blocked",
] as const;
export type Phase = (typeof PHASES)[number];
export type Actor = "user" | "ai";

/**
 * 사람 전용 명령(approve/reject/unlock/resume)이 실행된 환경.
 * 차단 장치가 아니라 흔적 남기기다(TTY 여부·환경변수는 꾸며낼 수 있다).
 * agents에는 감지된 환경변수의 **이름만** 담는다(값은 저장하지 않는다).
 */
export const ActionEnvSchema = z.object({ tty: z.boolean(), agents: z.array(z.string()) });
export type ActionEnv = z.infer<typeof ActionEnvSchema>;

/** 에이전트 실행 환경을 알려 주는 환경변수 이름. 실제 변수명을 확인한 것만 추가한다. */
export const AGENT_ENV_VARS = ["CLAUDECODE"] as const;

export function detectActionEnv(env: Record<string, string | undefined>, tty: boolean): ActionEnv {
  return { tty, agents: AGENT_ENV_VARS.filter((n) => !!env[n]) };
}

/** 경고가 필요한 환경인가: 에이전트 변수가 있거나 TTY가 없다 */
export function isSuspiciousEnv(env: ActionEnv | undefined): env is ActionEnv {
  return !!env && (env.agents.length > 0 || !env.tty);
}

export function describeEnv(env: ActionEnv): string {
  return [...env.agents, ...(env.tty ? [] : ["TTY 없음"])].join(", ");
}

/** 예: "⚠ design 승인이 에이전트 환경에서 실행됨(CLAUDECODE, TTY 없음). 직접 승인한 것이 맞는지 확인하세요." */
export function envWarning(label: string, env: ActionEnv): string {
  const verb = /승인$/.test(label) ? "승인한" : "실행한";
  return `⚠ ${label}${subjectParticle(label)} 에이전트 환경에서 실행됨(${describeEnv(env)}). 직접 ${verb} 것이 맞는지 확인하세요.`;
}

/** 주격 조사: 받침이 있으면 "이", 없으면 "가" (끝의 괄호는 무시) */
function subjectParticle(word: string): string {
  const ch = word.replace(/\s*\([^)]*\)$/, "").slice(-1);
  const code = ch.charCodeAt(0) - 0xac00;
  if (code < 0 || code > 11171) return "이";
  return code % 28 ? "이" : "가";
}

/** history의 note에서 사람 전용 명령 이름을 읽는다 */
export function humanActionLabel(note: string | undefined): string | null {
  if (!note) return null;
  let m = /^approve (design|tests)\b/.exec(note);
  if (m) return `${m[1]} 승인`;
  m = /^reject (design|tests)\b/.exec(note);
  if (m) return `${m[1]} 반려`;
  if (/^unlock tests\b/.test(note)) return "테스트 잠금 해제";
  if (/^resume\b/.test(note)) return "재개(resume)";
  return null;
}

/** history에 남은 사람 전용 명령 중 경고가 필요한 것(unlock으로 approvals가 지워져도 남는다) */
export function envWarnings(state: State): string[] {
  const out: string[] = [];
  for (const h of state.history) {
    const label = humanActionLabel(h.note);
    if (label && isSuspiciousEnv(h.env)) out.push(`${h.at} ${envWarning(label, h.env)}`);
  }
  return out;
}

const Approval = z
  .object({ at: z.string(), by: z.literal("user"), env: ActionEnvSchema.optional() })
  .nullable();

export const StateSchema = z
  .object({
    featureId: z.string().regex(/^F-\d{3,}(-[a-z0-9-]+)?$/),
    phase: z.enum(PHASES),
    blocked: z
      .object({
        reason: z.string().min(1),
        resumePhase: z
          .enum(PHASES)
          .refine((p) => p !== "blocked", "resumePhase는 blocked일 수 없습니다"),
        at: z.string(),
      })
      .nullable(),
    approvals: z.object({ design: Approval, tests: Approval }),
    build: z.object({
      currentTask: z.string().nullable(),
      /** 작업 ID → 시도 횟수 */
      attempts: z.record(z.string(), z.number().int().min(0)),
      /** 통과한 작업 ID 목록 */
      completed: z.array(z.string()).default([]),
    }),
    verify: z.object({ reviewRounds: z.number().int().min(0) }),
    history: z.array(
      z.object({
        at: z.string(),
        from: z.enum(PHASES),
        to: z.enum(PHASES),
        actor: z.enum(["user", "ai"]),
        note: z.string().optional(),
        env: ActionEnvSchema.optional(),
      }),
    ),
  })
  .superRefine((s, ctx) => {
    if ((s.phase === "blocked") !== (s.blocked !== null)) {
      ctx.addIssue({
        code: "custom",
        path: ["blocked"],
        message: "phase가 blocked일 때만 blocked 정보가 있어야 합니다",
      });
    }
  });

export type State = z.infer<typeof StateSchema>;

export function initialState(featureId: string): State {
  return {
    featureId,
    phase: "new",
    blocked: null,
    approvals: { design: null, tests: null },
    build: { currentTask: null, attempts: {}, completed: [] },
    verify: { reviewRounds: 0 },
    history: [],
  };
}

export function statePath(root: string, featureId: string): string {
  return featureFile(root, featureId, "state.json");
}

/** 손상되었거나 스키마에 안 맞으면 명확한 오류로 중단한다(자동 복구 금지). */
export function parseState(text: string, file = "state.json"): State {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new HarnessError(
      `${file}이 올바른 JSON이 아닙니다: ${(e as Error).message}. 자동 복구하지 않습니다. git 기록에서 복원하세요.`,
      ExitCode.INTERNAL,
    );
  }
  const r = StateSchema.safeParse(raw);
  if (!r.success) {
    throw new HarnessError(
      `${file} 스키마 오류. 자동 복구하지 않습니다.`,
      ExitCode.INTERNAL,
      r.error.issues.map((i) => ({
        severity: "error" as const,
        file,
        message: `${i.path.join(".") || "(root)"}: ${i.message}`,
      })),
    );
  }
  return r.data;
}

export function readState(root: string, featureId: string): State {
  const file = statePath(root, featureId);
  if (!fs.existsSync(file)) {
    throw new HarnessError(`state.json이 없습니다: ${featureId}`, ExitCode.INTERNAL);
  }
  return parseState(fs.readFileSync(file, "utf8"), `.harness/features/${featureId}/state.json`);
}

export function writeState(root: string, state: State): void {
  StateSchema.parse(state);
  writeJsonAtomic(statePath(root, state.featureId), state);
}

export { systemClock };
export type { Clock };
