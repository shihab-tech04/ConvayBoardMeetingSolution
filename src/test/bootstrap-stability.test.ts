import { describe, it, expect, beforeEach, vi } from "vitest";
import { removeBrokenPrototypeState } from "../app/utils/prototypeCleanup";

describe("Bootstrap Stability & Prototype Cleanup", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it("safely handles restricted storage without crashing when running removeBrokenPrototypeState", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("Storage restricted");
    });

    expect(() => {
      removeBrokenPrototypeState();
    }).not.toThrow();

    vi.restoreAllMocks();
  });

  it("preserves canonical bms keys while cleaning up prototype artifacts using production removeBrokenPrototypeState", () => {
    localStorage.setItem("bms.users", JSON.stringify([{ id: "u-1", name: "Admin" }]));
    localStorage.setItem("bms_reg_old", "stale");
    localStorage.setItem("theme", "dark"); // prototype key to clean

    removeBrokenPrototypeState();

    expect(localStorage.getItem("bms.users")).not.toBeNull();
    expect(localStorage.getItem("bms_reg_old")).toBeNull();
    expect(localStorage.getItem("theme")).toBeNull();
    expect(localStorage.getItem("bms.prototype.cleanup.version")).toBe("1");
  });
});
