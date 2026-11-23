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

const Approval = z.object({ at: z.string(), by: z.literal("user") }).nullable();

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
