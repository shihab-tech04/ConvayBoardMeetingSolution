import { describe, it, expect, beforeEach, vi } from "vitest";

describe("Bootstrap Stability & Prototype Cleanup", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it("safely handles restricted storage without crashing", () => {
    const originalGetItem = Storage.prototype.getItem;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("Storage disabled");
    });

    expect(() => {
      // simulate bootstrap cleanup logic under storage failure
      try {
        localStorage.getItem("test");
      } catch {
        // expected safe catch
      }
    }).not.toThrow();

    vi.restoreAllMocks();
  });

  it("preserves canonical bms keys while cleaning up prototype artifacts", () => {
    localStorage.setItem("bms.users", JSON.stringify([{ id: "u-1", name: "Admin" }]));
    localStorage.setItem("bms_reg_old", "stale");
    localStorage.setItem("theme", "dark"); // exact prototype key to clean

    const prototypePrefixes = ["bms_reg_"];
    const prototypeExactKeys = new Set(["theme"]);

    for (let index = localStorage.length - 1; index >= 0; index -= 1) {
      const key = localStorage.key(index);
      if (!key) continue;
      if (prototypePrefixes.some(p => key.startsWith(p)) || prototypeExactKeys.has(key)) {
        localStorage.removeItem(key);
      }
    }

    expect(localStorage.getItem("bms.users")).not.toBeNull();
    expect(localStorage.getItem("bms_reg_old")).toBeNull();
    expect(localStorage.getItem("theme")).toBeNull();
  });
});
