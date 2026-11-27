/** StrictMode runs effect, cleanup, effect: the open list must still load in dev (task 13 note). */
import "../support/jsdom-stubs";
import { cleanup, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, expect, it } from "vitest";
import { LiveStateProvider, useLiveState } from "../../src/app/live-state";
import { Providers } from "../../src/app/Providers";
import { createScenario } from "../../src/data/fixture/scenarios";
import { createFakeLightPorts } from "../support/fake-light-ports";

afterEach(cleanup);

function Probe() {
  const { store } = useLiveState();
  return <span data-testid="loaded">{String(store.listLoaded)}</span>;
}

it("loads the open list under StrictMode", async () => {
  const scenario = createScenario("level2-waiting", { stepMs: 30 });
  const stop = scenario.start();
  render(
    <StrictMode>
      <Providers dataSource={scenario.source} lightPorts={createFakeLightPorts()}>
        <LiveStateProvider>
          <Probe />
        </LiveStateProvider>
      </Providers>
    </StrictMode>,
  );
  await screen.findByText("true", {}, { timeout: 2000 });
  stop();
});
