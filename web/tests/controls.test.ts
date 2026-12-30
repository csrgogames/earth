import { afterEach, describe, expect, it } from "vitest";
import { defaultSettings } from "../src/player/controls";

const nav = globalThis.navigator as Navigator & { deviceMemory?: number };
const origCores = nav.hardwareConcurrency;
const origMem = nav.deviceMemory;

function stub(cores: number, mem: number | undefined): void {
  Object.defineProperty(nav, "hardwareConcurrency", { value: cores, configurable: true });
  Object.defineProperty(nav, "deviceMemory", { value: mem, configurable: true });
}

afterEach(() => {
  Object.defineProperty(nav, "hardwareConcurrency", { value: origCores, configurable: true });
  Object.defineProperty(nav, "deviceMemory", { value: origMem, configurable: true });
});

describe("quality tier defaults", () => {
  it("touch devices start low regardless of hardware", () => {
    stub(16, 16);
    expect(defaultSettings(true).quality).toBe("low");
  });

  it("weak desktops start low", () => {
    stub(4, 8);
    expect(defaultSettings(false).quality).toBe("low");
    stub(8, 2);
    expect(defaultSettings(false).quality).toBe("low");
  });

  it("strong desktops start high", () => {
    stub(8, 6);
    expect(defaultSettings(false).quality).toBe("high");
    stub(16, undefined);
    expect(defaultSettings(false).quality).toBe("high");
  });

  it("mid desktops start medium", () => {
    stub(6, 4);
    expect(defaultSettings(false).quality).toBe("medium");
  });
});
