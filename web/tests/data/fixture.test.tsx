import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DataSourceProvider, useDataSource } from "../../src/data/data-source";
import { createFixtureDataSource } from "../../src/data/fixture";

describe("fixture Data_Source", () => {
  it("lists by status and reads one incident without a session", async () => {
    const source = createFixtureDataSource();
    const open = await source.listIncidents({ status: "open" });
    expect(open.ok && open.value.incidents.map((i) => i.incidentId)).toEqual(["inc-open-1"]);
    const one = await source.getIncident("inc-open-1");
    expect(one.ok && one.value.timeline.length).toBe(3);
    const missing = await source.getIncident("nope");
    expect(missing).toEqual({ ok: false, error: { kind: "not_found" } });
  });

  it("pushes events and connection changes to subscribers until they unsubscribe", () => {
    const source = createFixtureDataSource();
    const onEvent = vi.fn();
    const onStatus = vi.fn();
    const stopEvents = source.subscribeEvents(onEvent);
    source.subscribeConnection(onStatus);
    source.emit({ incidentId: "inc-open-1", seq: 4, type: "escalated", at: "2026-01-01T10:01:00.000Z", tier: 1 });
    stopEvents();
    source.emit({ incidentId: "inc-open-1", seq: 5, type: "unacknowledged", at: "2026-01-01T10:02:00.000Z", tier: 2 });
    source.setConnection("disconnected");
    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(onStatus).toHaveBeenCalledWith("disconnected");
    expect(source.getConnectionStatus()).toBe("disconnected");
  });

  it("is provided to screens by React context", async () => {
    function Probe() {
      return <span>{useDataSource().getConnectionStatus()}</span>;
    }
    render(
      <DataSourceProvider source={createFixtureDataSource({ connection: "connecting" })}>
        <Probe />
      </DataSourceProvider>,
    );
    expect(await screen.findByText("connecting")).toBeTruthy();
  });
});
