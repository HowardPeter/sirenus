/**
 * Inline dot size (control-room-ui 13.2, ui.md): data-size always names a levels.css rule (24 to 32),
 * so a size outside the range is never left without a width and height.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { InlineLight } from "../../src/light/inline-light";
import { renderLightWindow } from "../../src/app/production-deps";

afterEach(cleanup);

describe("inline dot size", () => {
  it.each([
    [96, "32"],
    [10, "24"],
    [28.4, "28"],
  ])("size %s renders data-size %s", (size, expected) => {
    render(<InlineLight state={2} size={size} />);
    expect(screen.getByTestId("light-slot").getAttribute("data-size")).toBe(expected);
  });

  it("the signed-out /light window uses a size that has a CSS rule", () => {
    render(<>{renderLightWindow()}</>);
    const size = Number(screen.getByTestId("light-slot").getAttribute("data-size"));
    expect(size).toBeGreaterThanOrEqual(24);
    expect(size).toBeLessThanOrEqual(32);
  });
});
