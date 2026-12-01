import type { FormField, EntryFormValue } from "../../../components/forms/EntryForm";
import { collectStepFields, type TemplateBuilderStep } from "./templateSchema";
import { isFieldConditionMet, validateCustomFieldValue } from "./templateDependencies";

export function isCustomLifecycleStep(step:TemplateBuilderStep) {
  return step.catalogId==="MT-41" && step.handler==="custom_sections_step" && step.componentId==="standard_sections" &&
    step.capabilityStatus==="supported" && (step.phase==="during_meeting" || step.phase==="post_meeting");
}
/** Scope the editor to certified static widgets and same-step conditions that
 * the shared form can represent faithfully. Server validation is authoritative. */
export function phaseEditorFields(step:TemplateBuilderStep):FormField[] | null {
  if (!isCustomLifecycleStep(step)) return null;
  const fields=collectStepFields(step);
  if (!fields.length) return null;
  for (const f of fields) {
    if (f.uiType==="file" || (f.optionsSource && f.optionsSource!=="static") || f.validation?.pattern) return null;
    if (f.condition) {
      const dep=fields.find(x=>x.key===f.condition?.fieldKey);
      if (!dep || dep.uiType==="number") return null;
      if (f.condition.operator==="equals" && (Array.isArray(f.condition.value) ||
        ((dep.uiType==="checkbox"||dep.uiType==="toggle") !== (typeof f.condition.value==="boolean")) ||
        dep.uiType==="multiselect")) return null;
    }
  }
  return fields.map(f=>({key:f.key,label:f.label,type:f.uiType,options:f.options,span:f.width==="full",required:f.required,
    placeholder:f.placeholder,helper:f.helper,rows:f.rows,variant:f.variant,
    condition:f.condition?{field:f.condition.fieldKey,value:f.condition.operator==="truthy"?true:(f.condition.value??"")}:undefined}));
}
export function normalizePhaseAnswers(step:TemplateBuilderStep, input:Record<string,EntryFormValue>) {
  if (!phaseEditorFields(step)) throw new Error("This step requires additional field integration.");
  const fields=collectStepFields(step), typed:Record<string,unknown>={};
  for (const f of fields) {
    const raw=input[f.key];
    if(raw===undefined) continue;
    if(f.uiType==="number") {
      if(raw==="") continue;
      const number=Number(raw);if(!Number.isFinite(number)) throw new Error(f.label+" must be a valid number.");
      typed[f.key]=number;
    } else if(f.uiType==="checkbox"||f.uiType==="toggle") {
      if(typeof raw!=="boolean") throw new Error(f.label+" must be a boolean."); typed[f.key]=raw;
    } else if(f.uiType==="multiselect") {
      if(!Array.isArray(raw)||!raw.every(x=>typeof x==="string")) throw new Error(f.label+" has invalid options."); typed[f.key]=raw;
    } else {
      if(typeof raw!=="string") throw new Error(f.label+" must be text."); typed[f.key]=raw;
    }
  }
  const visible:Record<string,unknown>={};
  for(const f of fields) {
    if(!isFieldConditionMet(f.condition,typed)) continue;
    const error=validateCustomFieldValue(f,typed);if(error) throw new Error(error);
    if(Object.prototype.hasOwnProperty.call(typed,f.key)) visible[f.key]=typed[f.key];
  }
  return visible;
}
