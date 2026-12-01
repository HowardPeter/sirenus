import type { AppDeps } from "../app/App";
import { productionDeps } from "../app/production-deps";
import type { WebConfig } from "../config/load";
import { createScenario, type Scenario } from "../data/fixture/scenarios";
import { createStubSession } from "./stub-session";

/** Built-in config: no Cognito, no endpoints. Tier waits as in the wireframes. */
export const FIXTURE_CONFIG: WebConfig = {
  region: "ap-southeast-1",
  apiUrl: "https://fixture.invalid",
  wsUrl: "wss://fixture.invalid",
  userPoolId: "fixture",
  userPoolClientId: "fixture",
  cognitoDomain: "https://fixture.invalid",
  tier1WaitSeconds: 120,
  tier2WaitSeconds: 120,
};

/** Same screens and providers as production; only config, session and Data_Source differ (12.1). */
export function createFixtureDeps(scenario: Scenario, onSignOut: () => void): AppDeps {
  return {
    ...productionDeps,
    loadConfig: async () => ({ status: "ready", config: FIXTURE_CONFIG }),
    createSession: () => createStubSession({ groups: scenario.groups, onSignOut }),
    createDataSource: () => scenario.source,
    drill: scenario.drill,
  };
}

export { createScenario };
