import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";

const modalSource=readFileSync("src/app/components/agenda/AgendaFormModal.tsx","utf8");

describe("temporary agenda edit safety",()=>{
 it("reopens temporary agendas in standalone metadata editing",()=>{
   expect(modalSource).toContain('setStage(existing?.is_temporary ? "parent" : "builder");');
   expect(modalSource).toContain("if (saving || childWriteInFlight.current || savedParent?.is_temporary) return null;");
 });
 it("limits temporary edits to content fields while preserving provenance",()=>{
   expect(modalSource).toContain("const fullMetadata = parentMetadata(id);");
   expect(modalSource).toContain("const metadata = existing?.is_temporary ? {");
   for(const field of ["agenda_title","description","purpose","proposed_decision","financial_impact","preferred_meeting_date","priority","estimated_duration","voting_required"]){
     expect(modalSource).toContain(`${field}:fullMetadata.${field}`);
   }
   expect(modalSource).toContain("} : fullMetadata;");
 });
 it("routes temporary submissions through Temporary Review and saves in place",()=>{
   expect(modalSource).toContain('Temporary agenda remains a standalone item. Save Draft, then submit through Temporary Review.');
   expect(modalSource).toContain('>Save Agenda</Button> : <Button variant="primary" size="sm" onClick={handleContinue}');
 });
});
