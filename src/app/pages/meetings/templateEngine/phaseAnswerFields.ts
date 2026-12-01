import type { FormField, EntryFormValue } from "../../../components/forms/EntryForm";
import { collectStepFields, type TemplateBuilderStep, type TemplateBuilderField } from "./templateSchema";
import { validateCustomFieldValue } from "./templateDependencies";

export function isCustomLifecycleStep(step:TemplateBuilderStep) {
  return step.catalogId==="MT-41" && step.handler==="custom_sections_step" && step.componentId==="standard_sections" &&
    step.capabilityStatus==="supported" && (step.phase==="during_meeting" || step.phase==="post_meeting");
}

function hasLocalAcyclicDependencies(fields:TemplateBuilderField[]) {
  const byKey=new Map(fields.map(f=>[f.key,f]));
  if(byKey.size!==fields.length) return false;
  return fields.every(f=>{
    const seen=new Set([f.key]);let dependency=f.condition?.fieldKey;
    while(dependency) {
      const target=byKey.get(dependency);
      if(!target||seen.has(dependency)) return false;
      seen.add(dependency);dependency=target.condition?.fieldKey;
    }
    return true;
  });
}

type FieldValue = string | number | boolean | string[];
function typedFieldValue(field:TemplateBuilderField,raw:EntryFormValue|undefined):FieldValue|undefined {
  if(raw===undefined) return undefined;
  if(field.uiType==="number") {
    if(raw===""|| (typeof raw==="string"&&!raw.trim())) return undefined;
    if(typeof raw!=="number"&&typeof raw!=="string") throw new Error(field.label+" must be a valid number.");
    const num=Number(raw);
    if(!Number.isFinite(num)) throw new Error(field.label+" must be a valid number.");
    return num;
  }
  if(field.uiType==="checkbox"||field.uiType==="toggle") {
    if(typeof raw!=="boolean") throw new Error(field.label+" must be a boolean.");
    return raw;
  }
  if(field.uiType==="multiselect") {
    if(!Array.isArray(raw)||!raw.every(x=>typeof x==="string")) throw new Error(field.label+" has invalid options.");
    return raw as string[];
  }
  if(typeof raw!=="string") throw new Error(field.label+" must be text.");
  return raw;
}

/** Mirror the SQL condition contract using canonical typed values, not
 * the shared form's display strings. Hidden ancestors contribute no values. */
function projectVisibleFields(fields:TemplateBuilderField[], input:Readonly<Record<string,EntryFormValue>>) {
  const byKey=new Map(fields.map(f=>[f.key,f]));
  const visible=new Map<string,boolean>();
  const values:Record<string,FieldValue>=Object.create(null);
  const errors=new Map<string,Error>();
  function active(field:TemplateBuilderField):boolean {
    if(visible.has(field.key)) return visible.get(field.key)!;
    const condition=field.condition;
    let show=true;
    if(condition) {
      const dep=byKey.get(condition.fieldKey);
      if(!dep) return false;
      const other=active(dep)?values[dep.key]:undefined;
      switch(condition.operator) {
        case "equals": show=other!==undefined&&other===condition.value; break;
        case "in": show=Array.isArray(condition.value)&&(Array.isArray(other)
          ? other.some(x=>(condition.value as string[]).includes(x))
          : condition.value.includes(String(other??"")));break;
        case "truthy": show=Array.isArray(other)?other.length>0:typeof other==="string"?!!other.trim()&&other!=="false":Boolean(other);break;
      }
    }
    visible.set(field.key,show);
    if(show) {
      try {
        const value=typedFieldValue(field,Object.prototype.hasOwnProperty.call(input,field.key)?input[field.key]:undefined);
        if(value!==undefined) values[field.key]=value;
      } catch(error) {
        errors.set(field.key,error instanceof Error?error:new Error("Invalid field value."));
      }
    }
    return show;
  }
  fields.forEach(active);
  return {visible,values,errors};
}

/** Certified static widgets only. Linked fields, files, regex and conditions
 * outside this step require separate authoritative integration. */
export function phaseEditorFields(step:TemplateBuilderStep):FormField[] | null {
  if (!isCustomLifecycleStep(step)) return null;
  const fields=collectStepFields(step);
  if (!fields.length || !hasLocalAcyclicDependencies(fields)) return null;
  for (const f of fields) {
    if (f.uiType==="file" || (f.optionsSource && f.optionsSource!=="static") || f.validation?.pattern) return null;
    if(f.condition?.operator==="equals" && Array.isArray(f.condition.value)) return null;
  }
  return fields.map(f=>({key:f.key,label:f.label,type:f.uiType,options:f.options,span:f.width==="full",required:f.required,
    placeholder:f.placeholder,helper:f.helper,rows:f.rows,variant:f.variant,
    visibleWhen:f.condition?values=>projectVisibleFields(fields,values).visible.get(f.key)===true:undefined}));
}
export function normalizePhaseAnswers(step:TemplateBuilderStep, input:Record<string,EntryFormValue>) {
  if (!phaseEditorFields(step)) throw new Error("This step requires additional field integration.");
  const fields=collectStepFields(step);
  const {visible,values,errors}=projectVisibleFields(fields,input);
  for(const f of fields) {
    if(!visible.get(f.key)) continue;
    const invalid=errors.get(f.key);if(invalid) throw invalid;
    if(f.required && (f.uiType==="checkbox"||f.uiType==="toggle") && values[f.key]===undefined) throw new Error(f.label+" is required.");
    const error=validateCustomFieldValue({...f,condition:undefined},values);if(error) throw new Error(error);
  }
  return values;
}
