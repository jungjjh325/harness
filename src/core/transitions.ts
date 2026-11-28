import { ExitCode, HarnessError } from "./errors.js";
import type { ActionEnv, Actor, Phase, State } from "./state.js";
import type { Clock } from "./fsutil.js";

/**
 * 상태 머신 전이 규칙. 허용된 전이는 여기에서만 정의한다.
 *
 * new → spec → design → design_review(게이트①) → tests → tests_review(게이트②)
 *     → build → verify → done
 * verify → build (blocker), 어느 단계든 → blocked, blocked → resumePhase(사람)
 */
export interface TransitionRule {
  from: Phase;
  to: Phase;
  actors: readonly Actor[];
  /** 어떤 명령이 이 전이를 일으키는지(문서화/검증용) */
  via: string;
}

const ANY: readonly Actor[] = ["user", "ai"];
const USER: readonly Actor[] = ["user"];

export const TRANSITIONS: readonly TransitionRule[] = [
  { from: "new", to: "spec", actors: ANY, via: "new" },
  { from: "spec", to: "design", actors: ANY, via: "advance" },
  { from: "design", to: "design_review", actors: ANY, via: "advance" },
  { from: "design_review", to: "tests", actors: USER, via: "approve design" },
  { from: "design_review", to: "design", actors: USER, via: "reject design" },
  { from: "tests", to: "tests_review", actors: ANY, via: "advance" },
  { from: "tests_review", to: "build", actors: USER, via: "approve tests" },
  { from: "tests_review", to: "tests", actors: USER, via: "reject tests" },
  { from: "build", to: "verify", actors: ANY, via: "advance" },
  { from: "verify", to: "done", actors: ANY, via: "verify" },
  { from: "verify", to: "build", actors: ANY, via: "verify (blocker)" },
  // 테스트 잠금 해제(사람만): 게이트②로 되돌린다
  { from: "build", to: "tests_review", actors: USER, via: "unlock tests" },
  { from: "verify", to: "tests_review", actors: USER, via: "unlock tests" },
  { from: "blocked", to: "tests_review", actors: USER, via: "unlock tests" },
];

/** 게이트 단계: 사람의 approve 없이는 통과하지 않는다. */
export const GATE_PHASES: readonly Phase[] = ["design_review", "tests_review"];

export function findRule(from: Phase, to: Phase): TransitionRule | undefined {
  return TRANSITIONS.find((t) => t.from === from && t.to === to);
}

export function canTransition(from: Phase, to: Phase, actor: Actor): boolean {
  if (to === "blocked") return from !== "blocked" && from !== "done";
  if (from === "blocked") return actor === "user"; // resume/unlock: 목적지는 transition()에서 검증
  const rule = findRule(from, to);
  return !!rule && rule.actors.includes(actor);
}

export interface TransitionOptions {
  actor: Actor;
  note?: string;
  clock: Clock;
  /** to === "blocked"일 때 필수 */
  blockedReason?: string;
  /** 사람 전용 명령의 실행 환경(history에 남긴다) */
  env?: ActionEnv;
}

/** 새 State를 돌려준다(원본 불변). 허용되지 않은 전이는 오류. */
export function transition(state: State, to: Phase, opts: TransitionOptions): State {
  const from = state.phase;
  if (!canTransition(from, to, opts.actor)) {
    const rule = to !== "blocked" ? findRule(from, to) : undefined;
    const why =
      rule && !rule.actors.includes(opts.actor)
        ? `이 전이(${rule.via})는 사람만 실행할 수 있습니다`
        : "허용되지 않은 전이입니다";
    throw new HarnessError(`${from} → ${to}: ${why}`, ExitCode.USAGE);
  }
  const at = opts.clock();
  const next: State = structuredClone(state);

  if (to === "blocked") {
    if (!opts.blockedReason)
      throw new HarnessError("blocked 전이에는 사유가 필요합니다", ExitCode.USAGE);
    next.blocked = {
      reason: opts.blockedReason,
      resumePhase: from as Exclude<Phase, "blocked">,
      at,
    };
  } else if (from === "blocked") {
    const allowed = new Set<Phase>([state.blocked!.resumePhase]);
    if (["build", "verify", "done"].includes(state.blocked!.resumePhase))
      allowed.add("tests_review");
    if (!allowed.has(to)) {
      throw new HarnessError(
        `blocked 해제는 ${[...allowed].join(" 또는 ")}(으)로만 가능합니다`,
        ExitCode.USAGE,
      );
    }
    next.blocked = null;
  }
  next.phase = to;
  next.history.push({
    at,
    from,
    to,
    actor: opts.actor,
    ...(opts.note ? { note: opts.note } : {}),
    ...(opts.env ? { env: structuredClone(opts.env) } : {}),
  });
  return next;
}
