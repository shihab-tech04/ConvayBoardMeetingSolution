import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {formatAgendaHistoryTimestamp,agendaHistoryComments} from "../app/pages/register-stock/agendaHistoryPresentation";
describe("AG-08 complete review event display",()=>{
 it("distinguishes events on the same day and renders time with a timezone",()=>{
   const a=formatAgendaHistoryTimestamp("2026-12-03T04:20:01Z");
   const b=formatAgendaHistoryTimestamp("2026-12-03T04:20:02Z");
   expect(a).not.toEqual(b);
   expect(a).toEqual(new Intl.DateTimeFormat(undefined,{year:"numeric",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit",second:"2-digit",timeZone:"Asia/Dhaka",timeZoneName:"short"}).format(new Date("2026-12-03T04:20:01Z")));
 });
 it("does not fabricate precision for legacy date-only or ambiguous timestamps",()=>{
   expect(formatAgendaHistoryTimestamp("2026-12-03")).toBe("2026-12-03");
   expect(formatAgendaHistoryTimestamp("2026-12-03T10:20:01")).toBe("2026-12-03T10:20:01");
   expect(formatAgendaHistoryTimestamp(undefined)).toBe("—");
   expect(formatAgendaHistoryTimestamp("invalid")).toBe("invalid");
 });
 it("retains both review note and reason without duplicates",()=>{
   expect(agendaHistoryComments({note:"Note",reason:"Reason"})).toEqual(["Note","Reason"]);
   expect(agendaHistoryComments({note:"Same",reason:"Same"})).toEqual(["Same"]);
   expect(agendaHistoryComments({note:"",reason:"  "})).toEqual([]);
 });
 it("uses the same full timestamp, actor role and review context in both drawers",()=>{
   const source=readFileSync("src/app/pages/register-stock/Register4ListPage.tsx","utf8");
   expect(source.match(/formatAgendaHistoryTimestamp\(entry.at\)/g)).toHaveLength(2);
   expect(source.match(/agendaHistoryComments\(entry\)/g)).toHaveLength(2);
   expect(source.match(/\{\(entry.actor_role \|\| entry.role\)/g)).toHaveLength(2);
 });
});