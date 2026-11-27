import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Region, type RegionProps } from "../../src/components/Region";
import { labels } from "../../src/text/ui-text";
import "../support/jsdom-stubs";

function show(over: Partial<RegionProps>) {
  const onRetry = vi.fn();
  render(
    <MantineProvider>
      <Region loading={false} error={false} empty={false} emptyText="Nothing here." onRetry={onRetry} {...over}>
        <div data-testid="data">rows</div>
      </Region>
    </MantineProvider>,
  );
  return onRetry;
}

describe("Region", () => {
  it("shows a skeleton while loading", () => {
    show({ loading: true });
    expect(screen.getByTestId("region-skeleton")).toBeInTheDocument();
    expect(screen.queryByTestId("data")).toBeNull();
  });

  it("shows the empty sentence", () => {
    show({ empty: true });
    expect(screen.getByTestId("region-empty")).toHaveTextContent("Nothing here.");
  });

  it("shows the alert with Retry, and Retry calls back", () => {
    const onRetry = show({ error: true, empty: true });
    expect(screen.getByTestId("region-error")).toHaveTextContent(labels.loadError);
    fireEvent.click(screen.getByTestId("region-retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("keeps held data under the alert when a later read fails", () => {
    show({ error: true });
    expect(screen.getByTestId("region-error")).toBeInTheDocument();
    expect(screen.getByTestId("data")).toBeInTheDocument();
  });

  it("shows the data", () => {
    show({});
    expect(screen.getByTestId("data")).toBeInTheDocument();
  });
});
