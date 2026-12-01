/**
 * Shell phone notice (virtual-phone 2.6, 2.7): the "opened" notice shows only when the port reports
 * `opened === true`; a result with `opened: false, blocked: false` shows no notice.
 */
import "../support/jsdom-stubs";
import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DrillStateProvider } from "../../src/app/drill-state";
import { Providers } from "../../src/app/Providers";
import { Shell } from "../../src/app/Shell";
import { createFixtureDataSource } from "../../src/data/fixture";
import type { DrillSource } from "../../src/data/drill-source";
import { createFakeLightPorts } from "../support/fake-light-ports";
import { setViewportWidth } from "../support/viewport";

const portResult = vi.hoisted(() => ({ value: { opened: false, blocked: false } }));

vi.mock("../../src/virtual-phone/window-port", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/virtual-phone/window-port")>()),
  createPhoneWindowPort: () => ({ open: () => portResult.value }),
}));

const session = { getAccessToken: async () => "t", renew: async () => true };
const config = {
  status: "on",
  drillApiUrl: "https://drill.example.test",
  callMode: "stub",
  operatorAudioUrl: "https://audio.example.test/operator-audio",
} as const;

afterEach(() => {
  cleanup();
  setViewportWidth(1440);
});

async function clickPhoneButton(result: { opened: boolean; blocked: boolean }) {
  portResult.value = result;
  setViewportWidth(1440);
  const source = {
    listScenarios: vi.fn(async () => ({ ok: true as const, value: [] })),
    listRuns: vi.fn(async () => ({ ok: true as const, value: [] })),
  } as unknown as DrillSource;
  render(
    <MantineProvider>
      <Providers dataSource={createFixtureDataSource({ connection: "connected" })} lightPorts={createFakeLightPorts()}>
        <DrillStateProvider session={session as never} loadConfig={async () => config} createSource={() => source}>
          <Shell level={0} sessionStatus="signed_in" isDemoUser={false} onSignIn={() => undefined} displayName="Ada" />
        </DrillStateProvider>
      </Providers>
    </MantineProvider>,
  );
  fireEvent.click(await screen.findByTestId("phone-button"));
}

describe("phone notice from the port result", () => {
  it("shows no notice when the port reports neither opened nor blocked", async () => {
    await clickPhoneButton({ opened: false, blocked: false });
    expect(screen.queryByTestId("phone-notice")).toBeNull();
  });

  it("shows the opened notice when opened is true", async () => {
    await clickPhoneButton({ opened: true, blocked: false });
    expect(screen.getByTestId("phone-notice")).toBeTruthy();
  });

  it("shows the blocked notice when blocked", async () => {
    await clickPhoneButton({ opened: false, blocked: true });
    expect(screen.getByTestId("phone-notice").getAttribute("role")).toBe("alert");
  });
});
