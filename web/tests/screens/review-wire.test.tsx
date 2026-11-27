/** Review screen fed by the review golden through the real live source (control-room-wire-fix 2.1 to 2.3, 3.1). */
import "../support/jsdom-stubs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MantineProvider } from "@mantine/core";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Providers } from "../../src/app/Providers";
import { createLiveSource } from "../../src/data/live/live-source";
import { ReviewScreen } from "../../src/screens/review/ReviewScreen";
import { labels } from "../../src/text/ui-text";
import { createFakeLightPorts } from "../support/fake-light-ports";

const golden = (name: string) =>
  readFileSync(join(__dirname, "..", "..", "..", "services", "tests", "golden", name), "utf8");

function liveSource(body: string) {
  const fetchFn = (async () => ({ status: 200, text: async () => body })) as unknown as typeof fetch;
  return createLiveSource({
    config: { apiUrl: "https://api.test", wsUrl: "wss://ws.test" },
    session: { getAccessToken: () => "token" },
    fetchFn,
    createSocket: () => ({ start() {}, stop() {} }) as never,
  });
}

function renderReview(body: string) {
  return render(
    <MantineProvider>
      <Providers dataSource={liveSource(body)} lightPorts={createFakeLightPorts()}>
        <ReviewScreen />
      </Providers>
    </MantineProvider>,
  );
}

describe("Review with the review golden (2.1, 2.2, 2.3)", () => {
  it("renders both items and the averages from the wire reply", async () => {
    renderReview(golden("web-read-review.json"));
    const acked = await screen.findByTestId("closed-row-inc-closed-1");
    expect(screen.getByTestId("closed-row-inc-closed-2")).toBeInTheDocument();
    expect(within(acked).getByTestId("mtta").textContent).toBe("01:30");
    expect(within(acked).getByTestId("mttr").textContent).toBe("10:00");
    expect(screen.getByTestId("avg-mtta").textContent).toBe("01:30");
    expect(screen.getByTestId("avg-mttr").textContent).toBe("07:30");
  });

  it("shows 'no ack' for the item without MTTA", async () => {
    renderReview(golden("web-read-review.json"));
    const row = await screen.findByTestId("closed-row-inc-closed-2");
    expect(within(row).getByTestId("mtta").textContent).toBe(labels.noAck);
    expect(within(row).getByTestId("mttr").textContent).toBe("05:00");
  });

  it("renders the empty golden with the empty text", async () => {
    renderReview(golden("web-read-review-empty.json"));
    expect(await screen.findByText(labels.noClosedIncidents)).toBeInTheDocument();
  });
});
