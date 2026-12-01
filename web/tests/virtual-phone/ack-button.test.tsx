/** The Ack button sends no `channel` (virtual-phone 8.10). Fixture source wrapped to record requests. */
import "../support/jsdom-stubs";
import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Providers } from "../../src/app/Providers";
import { createFixtureDataSource, type FixtureDataSource } from "../../src/data/fixture";
import { IncidentScreen } from "../../src/screens/incident";
import { labels } from "../../src/text/ui-text";
import { createFakeLightPorts } from "../support/fake-light-ports";

describe("Ack button (8.10)", () => {
  it("calls ack with the Incident_Id and no channel key", async () => {
    const base = createFixtureDataSource({ ackOutcome: { result: "acked", tier: 1, channel: "web" } });
    const requests: Array<Record<string, unknown>> = [];
    const source: FixtureDataSource = {
      ...base,
      ack: (request) => {
        requests.push(request as Record<string, unknown>);
        return base.ack(request);
      },
    };
    render(
      <MantineProvider>
        <Providers dataSource={source} lightPorts={createFakeLightPorts()}>
          <IncidentScreen incidentId="inc-open-1" />
        </Providers>
      </MantineProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: labels.ackButton }));
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]).toEqual({ incidentId: "inc-open-1" });
    expect("channel" in requests[0]!).toBe(false);
  });
});
