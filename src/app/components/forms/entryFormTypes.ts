import type React from "react";
import type { StagedFileReference } from "../../services/meetings/stagedFileService";

export type EntryFieldType =
  | "text" | "email" | "phone" | "number" | "date" | "time" | "datetime"
  | "textarea" | "select" | "multiselect" | "searchable-select"
  | "radio" | "checkbox" | "toggle" | "file"
  | "readonly" | "repeatable-group" | "conditional-group";

export type EntryFormValue =
  | string
  | string[]
  | boolean
  | File[]
  | StagedFileReference[]
  | Array<File | StagedFileReference>
  | number;

export interface FormField {
  key?: string;
  /** Optional row key that stores the canonical select value when the visible row key stores a display label. */
  initialValueKey?: string;
  label: string;
  type: EntryFieldType;
  options?: Array<string | { value: string; label: string }>;
  span?: boolean;
  required?: boolean;
  placeholder?: string;
  helper?: string;
  defaultValue?: string | string[] | boolean | number;
  maxFiles?: number;
  maxSizeMB?: number;
  accept?: string[];
  multiple?: boolean;
  rows?: number;
  disabled?: boolean;
  readOnly?: boolean;
  min?: number;
  max?: number;
  integer?: boolean;
  numberStep?: number | "any";
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  condition?: { field: string; value: string | string[] | boolean | number };
  /** Opt-in typed visibility for dynamic forms with an authoritative condition contract. */
  visibleWhen?: (values: Readonly<Record<string, EntryFormValue>>) => boolean;
  /** Only when visibleWhen is the authored template condition, never a permission guard. */
  previewConditionOnly?: boolean;
  subFields?: FormField[];
  minRows?: number;
  maxRows?: number;
  /** Step index this field belongs to (0-based). Used with formSteps. */
  step?: number;
  /** For repeatable-group: singular label for each item card (e.g. "Participant", "Agenda Item"). */
  itemLabel?: string;
  /** For radio: "segmented" renders compact icon+label buttons instead of radio circles. */
  variant?: "segmented";
  /** For segmented radio: icon component for each option (same order as options). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  optionIcons?: React.ElementType<any>[];
}

/** Section definition for the opt-in meeting-wizard section layout. */
export interface SectionDef {
  id: string;
  step: number;
  title: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  icon: React.ElementType<any>;
  description?: string;
  /** Keys of FormField entries that belong to this section. */
  fieldKeys: string[];
  /** Optional content rendered after the mode selector field and before the remaining fields. */
  extraContent?: (
    values: Record<string, EntryFormValue>,
    onChange: (patch: Record<string, EntryFormValue>) => void
  ) => React.ReactNode;
}

export interface EntryFormProps {
  fields: FormField[];
  onClose: () => void;
  onSubmit?: (values: Record<string, EntryFormValue>) => void | Promise<void>;
  /** Opt out of automatic closing when the parent must await a persisted save. */
  closeOnSubmit?: boolean;
  submitLabel?: string;
  initialValues?: Record<string, EntryFormValue>;
  onSaveDraft?: (values: Record<string, EntryFormValue>) => void;
  externalErrors?: Record<string, string>;
  hideFooter?: boolean;
  isLoading?: boolean;
  /** If set, only render fields whose step === visibleStep (or step is undefined) */
  visibleStep?: number;
  onNext?: (values: Record<string, EntryFormValue>) => void;
  onBack?: () => void;
  isFirstStep?: boolean;
  isLastStep?: boolean;
  /**
   * When provided, the <form> element receives this id and the internal footer
   * is suppressed. Place submit buttons with form={formId} in the parent
   * AppModal footer slot instead.
   */
  formId?: string;
  /** When provided, groups visible fields into section cards (opt-in meeting wizard layout). */
  sections?: SectionDef[];
  /** When set, renders custom content at the top of the current step (e.g. a review summary panel).
   *  Receives current allValues and a stable setter so the renderer can push values back into the form. */
  customStepRenderer?: (
    values: Record<string, EntryFormValue>,
    onValuesChange: (patch: Record<string, EntryFormValue>) => void,
  ) => React.ReactNode;
  /** Called on every allValues change so parent can read latest form state without a ref. */
  onValuesSync?: (values: Record<string, EntryFormValue>) => void;
  /** Verified workspace tenant and actor scope for staged file metadata & downloads. */
  tenantId?: string | null;
  actorUserId?: string | null;
  /** Invoked when a previously staged file reference is removed from a field. */
  onRemoveStagedFile?: (ref: StagedFileReference, fieldKey: string) => void;
  /** Render all controls read-only and bypass required validation (used for template preview). */
  readOnly?: boolean;
  /** Navigation only; read-only forms never invoke write-capable callbacks. */
  onReadOnlyContinue?: () => void;
  /** Include authored conditional fields only in a read-only template preview. */
  forceShowConditionalFields?: boolean;
}
