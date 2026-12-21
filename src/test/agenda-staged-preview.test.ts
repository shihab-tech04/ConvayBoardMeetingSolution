import { describe, expect, it, vi } from "vitest";
import { openStagedAgendaPreview } from "../app/components/agenda/studio/agendaStagedPreview";

function makePreview() {
  return {
    opener: {} as unknown,
    closed: false,
    location: { replace: vi.fn() },
    close: vi.fn(),
  };
}

describe("private staged attachment preview", () => {
  it("opens during the click and navigates only after the signed URL resolves", async () => {
    const preview = makePreview();
    const open = vi.fn(() => preview);
    let finish!: (value: { ok: boolean; downloadUrl: string }) => void;
    const pending = new Promise<{ ok: boolean; downloadUrl: string }>((resolve) => { finish = resolve; });
    const result = openStagedAgendaPreview(() => pending, open);
    expect(open).toHaveBeenCalledOnce();
    expect(preview.opener).toBeNull();
    expect(preview.location.replace).not.toHaveBeenCalled();
    finish({ ok: true, downloadUrl: "https://storage.example.test/signed" });
    expect(await result).toBe("opened");
    expect(preview.location.replace).toHaveBeenCalledWith("https://storage.example.test/signed");
  });

  it("closes the empty tab when the private link cannot be resolved", async () => {
    const preview = makePreview();
    expect(await openStagedAgendaPreview(async () => ({ ok: false }), () => preview)).toBe("failed");
    expect(preview.close).toHaveBeenCalledOnce();
    expect(preview.location.replace).not.toHaveBeenCalled();
  });

  it("closes the empty tab on errors and handles blocked or closed tabs", async () => {
    const preview = makePreview();
    expect(await openStagedAgendaPreview(async () => { throw new Error(); }, () => preview)).toBe("failed");
    expect(preview.close).toHaveBeenCalledOnce();
    const resolve = vi.fn(async () => ({ ok: true, downloadUrl: "https://storage.example.test/signed" }));
    expect(await openStagedAgendaPreview(resolve, () => null)).toBe("blocked");
    expect(resolve).not.toHaveBeenCalled();
    const closed = { ...makePreview(), closed: true };
    expect(await openStagedAgendaPreview(resolve, () => closed)).toBe("closed");
    expect(closed.location.replace).not.toHaveBeenCalled();
  });
});
