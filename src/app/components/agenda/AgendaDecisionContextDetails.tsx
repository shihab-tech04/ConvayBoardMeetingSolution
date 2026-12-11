import React from "react";
import type { AgendaDecisionContext } from "./agendaDecisionContext";

/** Read-only review of the same author metadata. Do not infer a preference
 * from meeting_date or render an amount as an accounting transaction. */
export function AgendaDecisionContextDetails({item,compact=false}:{item:Partial<AgendaDecisionContext>;compact?:boolean}) {
  const rows=[["Proposed decision",item.proposed_decision],["Financial impact",item.financial_impact],["Preferred meeting date",item.preferred_meeting_date]]
    .filter((row):row is [string,string] => typeof row[1]==="string" && !!row[1].trim());
  if(!rows.length) return null;
  return <section className={compact?undefined:"detail-section"} style={compact?{marginTop:8}:undefined}>
    {!compact && <h3 className="detail-section__head detail-section__head--static">Decision context</h3>}
    <dl style={{display:"grid",gap:8,margin:0}}>
      {rows.map(([label,value])=><div key={label}>
        <dt style={{fontSize:compact?11:12,fontWeight:600,color:"var(--color-text-secondary)"}}>{label}</dt>
        <dd style={{margin:"2px 0 0",whiteSpace:"pre-wrap",overflowWrap:"anywhere",fontSize:compact?12:14,color:"var(--color-text-primary)"}}>{value}</dd>
      </div>)}
    </dl>
  </section>;
}
