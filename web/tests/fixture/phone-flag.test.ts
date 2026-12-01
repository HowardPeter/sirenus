// @vitest-environment node
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { htmlInputs, PHONE_FLAG } from "../../vite.config";

// Requirements 10.5, 10.7: the phone page is an input, and the flag is on, only when its file exists.

describe("Phone_Flag", () => {
  it("follows the existence of web/virtual/phone/index.html", () => {
    expect(PHONE_FLAG).toBe(existsSync(resolve(__dirname, "../../virtual/phone/index.html")));
  });

  it("adds the phone page as an input when the flag is on", () => {
    const keys = Object.keys(htmlInputs("production", { light: false, phone: true }));
    expect(keys).toEqual(["index", "virtual/phone/index"]);
  });

  it("adds no phone input when the flag is off", () => {
    expect(Object.keys(htmlInputs("production", { light: false, phone: false }))).toEqual(["index"]);
  });

  it("is defined as true for Vitest", () => {
    expect((globalThis as { __SIRENUS_VIRTUAL_PHONE__?: boolean }).__SIRENUS_VIRTUAL_PHONE__).toBe(true);
  });
});
