import type { Config } from "../config.js";
import type { Runner } from "./types.js";
import { VitestRunner } from "./vitest.js";
import { PytestRunner } from "./pytest.js";

/** 러너 레지스트리. 새 스택은 여기에 등록한다(NFR-5). */
const REGISTRY: Record<Config["runner"], (command: string) => Runner> = {
  vitest: (c) => new VitestRunner(c),
  pytest: (c) => new PytestRunner(c),
};

export function createRunner(config: Config): Runner {
  return REGISTRY[config.runner](config.commands.test);
}

export type { Runner, RunResult, TestResult, RunOptions } from "./types.js";
