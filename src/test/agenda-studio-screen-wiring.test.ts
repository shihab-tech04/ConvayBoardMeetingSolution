import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const page = readFileSync(resolve(process.cwd(), "src/app/pages/register-stock/Register4ListPage.tsx"), "utf8");
const sendView = readFileSync(resolve(process.cwd(), "src/app/components/agenda/studio/AgendaSendReviewView.tsx"), "utf8");
const stages = ["builder", "templates", "final_preview", "send", "review"];

describe("Agenda Studio screen integration", () => {
  for (const [index, stage] of stages.entries()) {
    it(`uses scoped attachment data in ${stage}`, () => {
      const start = page.indexOf(`{studio.stage === "${stage}" && studio.activeRoot && (`);
      expect(start).toBeGreaterThanOrEqual(0);
      const next = index + 1 < stages.length
        ? page.indexOf(`{studio.stage === "${stages[index + 1]}" && studio.activeRoot && (`, start)
        : page.indexOf("</AppModal>", start);
      expect(next).toBeGreaterThan(start);
      const screen = page.slice(start, next);
      expect(screen).toContain("docLinks={studio.activeDocLinks}");
      expect(screen).toContain("documents={studio.activeDocuments}");
      expect(screen).toContain("versions={studio.activeDocumentVersions}");
    });
  }

  it("previews the exact scoped attachment from the builder", () => {
    const builder = page.slice(page.indexOf('<AgendaThreeColumnBuilder'), page.indexOf('<AgendaTemplateGalleryView'));
    expect(builder).toContain("studio.activeDocLinks.filter");
    expect(builder).toContain("links.length !== 1");
    expect(builder).toContain("studio.handlePreviewFrozenAttachment");
    expect(builder).toContain("studio.handlePreviewStagedAttachment");
  });

  it("preserves template confirmation, final preview, and send navigation", () => {
    expect(page).toContain("onContinueToSend={() => void studio.goToFinalPreviewFromTemplates()}");
    expect(page).toContain("onContinueToSend={() => void studio.goToSendFromFinalPreview()}");
    expect(page).toContain('onBack={() => studio.setStage("final_preview")}');
  });

  it("shows the document renderer preparation state", () => {
    expect(page).toContain("rendererPreparing={studio.rendererPreparing}");
    expect(sendView).toContain("rendererPreparing &&");
    expect(sendView).toContain('role="status"');
  });
});
