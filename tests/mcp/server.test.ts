/* eslint-disable @typescript-eslint/no-explicit-any -- MCP JSON 응답을 느슨하게 검사 */
import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer, AI_TOOL_NAMES, HUMAN_ONLY_NAMES } from "../../src/mcp/server.js";
import { copyFixture, fixedClock, write, VALID_SPEC } from "../helpers.js";
import { emptyIndex, writeIndex } from "../../src/core/feature.js";

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");

async function connect(root: string) {
  const server = createServer({ root, clock: fixedClock });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  return client;
}

function parse(r: unknown): any {
  return JSON.parse((r as { content: { text: string }[] }).content[0].text);
}

describe("MCP 서버", () => {
  it("AI용 도구만 노출하고 approve/reject/unlock/resume은 없다", async () => {
    const client = await connect(copyFixture("vitest-sample"));
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual([...AI_TOOL_NAMES].sort());
    for (const h of HUMAN_ONLY_NAMES) expect(names.some((n) => n.includes(h))).toBe(false);
  });

  it("server.ts는 사람 전용 게이트 모듈을 import하지 않는다", () => {
    const src = fs.readFileSync(path.join(REPO, "src/mcp/server.ts"), "utf8");
    expect(src).not.toMatch(/from\s+["'][^"']*gates(\.js)?["']/);
  });

  it("harness_status, harness_new, harness_check, harness_record_questions 호출", async () => {
    const root = copyFixture("vitest-sample");
    writeIndex(root, emptyIndex());
    const client = await connect(root);
    expect(parse(await client.callTool({ name: "harness_status", arguments: {} })).next.who).toBe(
      "user",
    );
    const n = parse(
      await client.callTool({ name: "harness_new", arguments: { request: "login feature" } }),
    );
    expect(n).toEqual({ featureId: "F-001-login-feature", phase: "spec" });

    const bad = parse(
      await client.callTool({ name: "harness_check", arguments: { kind: "spec" } }),
    );
    expect(bad.ok).toBe(false);
    write(root, `.harness/features/${n.featureId}/spec.md`, VALID_SPEC);
    const ok = parse(await client.callTool({ name: "harness_check", arguments: { kind: "spec" } }));
    expect(ok).toMatchObject({ kind: "spec", ok: true });

    const q = parse(
      await client.callTool({
        name: "harness_record_questions",
        arguments: {
          items: [{ question: "소셜 로그인 포함?", options: ["예", "아니오"], answer: "아니오" }],
        },
      }),
    );
    expect(q).toEqual({ path: `.harness/features/${n.featureId}/questions.md`, round: 1 });
    const adv = parse(await client.callTool({ name: "harness_advance", arguments: {} }));
    expect(adv).toMatchObject({ ok: true, to: "design" });
  });

  it("오류는 isError로 돌려준다", async () => {
    const client = await connect(copyFixture("vitest-sample"));
    const r = await client.callTool({ name: "harness_advance", arguments: {} });
    expect(r.isError).toBe(true);
    expect(parse(r).error).toContain("harness init");
  });

  describe("stdio (빌드된 dist)", () => {
    beforeAll(() => {
      execSync("npm run build", { cwd: REPO, stdio: "ignore" });
    }, 120000);

    it("실제 stdio 서버에 연결해 harness_status를 호출한다", async () => {
      const root = copyFixture("vitest-sample");
      writeIndex(root, emptyIndex());
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [path.join(REPO, "dist/mcp/server.js")],
        cwd: root,
      });
      const client = new Client({ name: "test", version: "0" });
      await client.connect(transport);
      try {
        const names = (await client.listTools()).tools.map((t) => t.name);
        expect(names).not.toContain("harness_approve");
        const st = parse(await client.callTool({ name: "harness_status", arguments: {} }));
        expect(st.initialized).toBe(true);
      } finally {
        await client.close();
      }
    });
  });
});
