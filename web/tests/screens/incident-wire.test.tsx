/** Incident screen fed by the incident and context goldens through the real live source (2.4, 2.11, 3.1). */
import "../support/jsdom-stubs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MantineProvider } from "@mantine/core";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Providers } from "../../src/app/Providers";
import { createLiveSource } from "../../src/data/live/live-source";
import { IncidentScreen } from "../../src/screens/incident";
import { labels } from "../../src/text/ui-text";
import { createFakeLightPorts } from "../support/fake-light-ports";

const ID = "inc-detail-1";
const golden = (name: string) =>
  readFileSync(join(__dirname, "..", "..", "..", "services", "tests", "golden", name), "utf8");

/** Serves the incident reply on the incident route and the context reply on the context route. */
function liveSource(incidentBody: string, contextBody: string) {
  const fetchFn = (async (url: string) => ({
    status: 200,
    text: async () => (String(url).includes("/context") ? contextBody : incidentBody),
  })) as unknown as typeof fetch;
  return createLiveSource({
    config: { apiUrl: "https://api.test", wsUrl: "wss://ws.test" },
    session: { getAccessToken: () => "token" },
    fetchFn,
    createSocket: () => ({ start() {}, stop() {} }) as never,
  });
}

function renderIncident(incidentBody: string, contextBody = golden("web-context-ok.json")) {
  return render(
    <MantineProvider>
      <Providers dataSource={liveSource(incidentBody, contextBody)} lightPorts={createFakeLightPorts()}>
        <IncidentScreen incidentId={ID} />
      </Providers>
    </MantineProvider>,
  );
}

describe("Incident with the context golden (2.4)", () => {
  it("shows log and CloudTrail lines and never 'Invalid Date'", async () => {
    const { container } = renderIncident(golden("web-read-incident.json"));
    await screen.findByRole("region", { name: labels.logs });
    const trail = screen.getByRole("region", { name: labels.cloudtrail });
    expect(trail).toHaveTextContent("UpdateFunctionConfiguration");
    expect(trail).toHaveTextContent("PutParameter");
    expect(container.textContent).not.toMatch(/Invalid Date/);
  });
});

describe("Incident timeline with the incident golden (6.8)", () => {
  it("names who acked and never renders an empty '{name} ({role})'", async () => {
    renderIncident(golden("web-read-incident.json"));
    const timeline = await screen.findByRole("region", { name: labels.timeline });
    await within(timeline).findByText(/Grace \(secondary\) acknowledged/);
    expect(timeline.textContent).not.toMatch(/\(\)/);
    expect(timeline.textContent).not.toMatch(/\{name\}|\{role\}/);
  });
});

describe("Incident details panel (2.11)", () => {
  it("shows details from the incident golden, open (control-room-drill 17.2)", async () => {
    const { container } = renderIncident(golden("web-read-incident.json"));
    await screen.findByText(labels.details);
    const panel = container.querySelector("details");
    expect(panel).not.toBeNull();
    expect(panel!.open).toBe(true);
    expect(panel!.textContent).toContain("burnRate");
    expect(panel!.textContent).toContain("14.4");
  });

  it("keeps the panel hidden when details is absent", async () => {
    const reply = JSON.parse(golden("web-read-incident.json"));
    delete reply.incident.details;
    const { container } = renderIncident(JSON.stringify(reply));
    await screen.findByRole("region", { name: labels.logs });
    expect(container.querySelector("details")).toBeNull();
    expect(screen.queryByText(labels.details)).not.toBeInTheDocument();
  });
});
