// Synthetic checks for the renderer actually running in the deployed image.
import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";

export const templateKeys = [
  "classic_board", "modern_corporate", "formal_governance", "compact_agenda",
];
const digest = value => createHash("sha256").update(value).digest("hex");
const fixtureHash = "a".repeat(64);
const owner = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

export function syntheticClaim(config, assets, templateKey) {
  const { tenant_id: tenant, locale, rendererRevision, organization } = config;
  const title = locale === "bn" ? "পর্ষদ সভার আলোচ্যসূচি" : "Board governance agenda";
  const rootId = "AGD-render-certification";
  const root = {
    id: rootId, agenda_id: rootId, tenant_id: tenant, agenda_title: title,
    agenda_reference: rootId, committee: "Board", approval_status: "Draft",
    confidentiality: "Internal", owner_user_id: owner,
    description: "<p>Verified text <strong>and bold</strong></p>",
    background_summary: title,
    agenda_studio: {
      business_version: 1, template_key: templateKey, template_revision: 1,
      recipients_to: [{ name: "Reviewer" }], recipients_cc: [],
    },
  };
  const child = {
    id: "child", agenda_id: "child", tenant_id: tenant, parent_agenda_id: rootId,
    agenda_level: 2, display_order: 1, agenda_title: title + " 2",
    description: "<p>Child body</p>", confidentiality: "Internal",
  };
  const grand = { ...child, id: "grand", agenda_id: "grand", parent_agenda_id: "child", agenda_level: 3 };
  return {
    tenant_id: tenant, actor_id: owner, root_id: rootId, version_no: 1, render_sha256: fixtureHash,
    content: {
      tenant_id: tenant, version_no: 1, root, items: [child, grand],
      links: [{
        id: "lib", tenant_id: tenant, agenda_id: rootId, origin: "library",
        document_id: "doc", document_version_id: "v1", version_label: "v1",
        file_name: "Library.pdf", mime_type: "application/pdf", sha256: fixtureHash, bytes: 10,
      }],
      staged_attachments: [{
        id: "stage", tenant_id: tenant, agenda_id: "grand", origin: "staged",
        upload_id: "upload", file_name: "Staged.txt", mime_type: "text/plain",
        sha256: fixtureHash, bytes: 10,
      }],
    },
    presentation: {
      locale, renderer_revision: rendererRevision, organization, assets,
      content_sha256: fixtureHash, resolved_user_names: { [owner]: "Fixture owner" },
    },
  };
}

export async function verifyDeployedRenderer({ origin, token, certifications, assets, fetchImpl = fetch }) {
  const endpoint = origin + "/render-agenda";
  const denied = await fetchImpl(endpoint, { method: "POST", body: "{}", signal: AbortSignal.timeout(65000) });
  if (denied.status !== 401) throw Error("Unauthenticated renderer request was not denied");
  let checked = 0;
  for (const config of certifications) {
    for (const template of templateKeys) {
      const claim = syntheticClaim(config, assets, template);
      let previous;
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await fetchImpl(endpoint, {
          method: "POST", signal: AbortSignal.timeout(65000),
          headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
          body: JSON.stringify(claim),
        });
        if (response.status !== 200 || response.headers.get("content-type") !== "application/pdf" ||
            response.headers.get("x-convay-render-sha256") !== claim.render_sha256 ||
            response.headers.get("x-convay-renderer-revision") !== config.rendererRevision) {
          throw Error("Renderer response did not match the synthetic claim");
        }
        const bytes = Buffer.from(await response.arrayBuffer());
        const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
        if (pdf.getPageCount() < 1) throw Error("Empty synthetic PDF");
        const hash = digest(bytes);
        if (previous && previous !== hash) throw Error("Synthetic PDF retry was not reproducible");
        previous = hash;
      }
      checked++;
    }
  }
  if (!checked) throw Error("No synthetic render checks configured");
  return { checked, templates: templateKeys.length };
}
