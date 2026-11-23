#!/usr/bin/env node
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { HarnessError } from "../core/errors.js";
import { systemClock, type Clock } from "../core/fsutil.js";
import { findRoot } from "../core/paths.js";
import * as wf from "../core/workflow.js";

/*
 * MCP 서버(stdio). AI가 써도 되는 도구만 노출한다.
 * approve / reject / unlock / resume(사람 전용)은 의도적으로 등록하지 않는다.
 * 이 파일은 core/gates.ts의 사람 전용 함수를 import하지 않는다(테스트로 확인).
 */

export const AI_TOOL_NAMES = [
  "harness_status",
  "harness_new",
  "harness_check",
  "harness_advance",
  "harness_test",
  "harness_verify",
  "harness_record_questions",
] as const;

export const HUMAN_ONLY_NAMES = ["approve", "reject", "unlock", "resume"] as const;

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

async function wrap(fn: () => unknown | Promise<unknown>): Promise<ToolResult> {
  try {
    const data = await fn();
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  } catch (e) {
    const body =
      e instanceof HarnessError
        ? { error: e.message, exitCode: e.exitCode, issues: e.issues }
        : { error: `내부 오류: ${(e as Error).message}` };
    return { content: [{ type: "text", text: JSON.stringify(body, null, 2) }], isError: true };
  }
}

export function createServer(opts: { root: string; clock?: Clock }): McpServer {
  const ctx: wf.Ctx = { root: opts.root, clock: opts.clock ?? systemClock };
  const server = new McpServer({ name: "harness", version: "0.1.0" });

  server.registerTool(
    "harness_status",
    {
      description: "현재 피처, 단계, 다음에 할 일(누가: 사람/AI, 무엇을)을 돌려준다.",
      annotations: { readOnlyHint: true },
    },
    () => wrap(() => wf.status(ctx)),
  );

  server.registerTool(
    "harness_new",
    {
      description: "새 피처를 만든다(request.md, 단계=spec). 진행 중인 피처가 있으면 거부된다.",
      inputSchema: {
        request: z.string().min(1).describe("한 줄 요구사항"),
        slug: z.string().optional(),
      },
    },
    ({ request, slug }) =>
      wrap(() => {
        const s = wf.newFeature(ctx, request, slug);
        return { featureId: s.featureId, phase: s.phase };
      }),
  );

  server.registerTool(
    "harness_check",
    {
      description:
        "spec/design/tests 산출물의 형식과 AC↔작업↔테스트 추적을 검증한다(파일을 바꾸지 않음).",
      inputSchema: { kind: z.enum(["spec", "design", "tests"]) },
      annotations: { readOnlyHint: true },
    },
    ({ kind }) =>
      wrap(() => {
        const r = wf.check(ctx, kind);
        return { kind: r.kind, ok: r.ok, issues: r.issues, trace: r.trace?.rows };
      }),
  );

  server.registerTool(
    "harness_advance",
    {
      description:
        "현재 단계의 완료 조건을 만족하면 다음 단계로 넘긴다. 게이트(설계/테스트 승인)는 통과시키지 못한다.",
    },
    () => wrap(() => wf.advance(ctx)),
  );

  server.registerTool(
    "harness_test",
    {
      description:
        "harness.yaml의 테스트 명령을 실행한다. tests 단계: 전부 red 확인. build 단계: 작업 단위 판정과 시도 횟수 기록(잠금 검증 포함).",
      inputSchema: {
        task: z
          .string()
          .regex(/^T-\d{3,}$/)
          .optional()
          .describe("작업 ID(기본: 현재 작업)"),
        note: z.string().optional().describe("이번 시도의 원인 가설/메모"),
      },
    },
    ({ task, note }) => wrap(() => wf.runTests(ctx, { task, note })),
  );

  server.registerTool(
    "harness_verify",
    {
      description:
        "전체 테스트·린트·타입체크·추적·커버리지·교차 리뷰 결과를 검사하고 report.md를 쓴다.",
    },
    () => wrap(() => wf.verify(ctx)),
  );

  server.registerTool(
    "harness_record_questions",
    {
      description: "요구사항 질문과 사용자 답변을 questions.md에 기록한다(한 번에 최대 5개).",
      inputSchema: {
        items: z
          .array(
            z.object({
              question: z.string().min(1),
              options: z.array(z.string()).optional(),
              answer: z.string().optional(),
            }),
          )
          .min(1)
          .max(5),
      },
    },
    ({ items }) => wrap(() => wf.recordQuestions(ctx, items)),
  );

  return server;
}

const isMain = (() => {
  try {
    return (
      !!process.argv[1] &&
      fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
})();

if (isMain) {
  const root = findRoot(process.env.HARNESS_ROOT ?? process.cwd());
  const server = createServer({ root });
  await server.connect(new StdioServerTransport());
}
