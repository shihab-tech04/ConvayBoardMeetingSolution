import React from "react";
import { FormControlLabel, Switch } from "@mui/material";
import { AppDateField } from "./AppDateField";
import { AppNumberField } from "./AppNumberField";
import { AppSelectField } from "./AppSelectField";
import { AppTextField } from "./AppTextField";
import type { FormField } from "./entryFormTypes";

export interface EntryFormSubFieldProps {
  field: FormField;
  sid: string;
  strValue: string;
  boolValue: boolean;
  error: string;
  disabled: boolean;
  readOnly: boolean;
  onStrChange: (id: string, value: string) => void;
  onBoolChange: (id: string, value: boolean) => void;
}

export function EntryFormSubField({
  field: sf,
  sid,
  strValue,
  boolValue,
  error: err,
  disabled: subDisabled,
  readOnly,
  onStrChange,
  onBoolChange,
}: EntryFormSubFieldProps) {
  const cls = sf.span ? "entry-form__field entry-form__field--span" : "entry-form__field";
  return (
    <div key={sid} className={cls}>
      {sf.type === "select" ? (
        <AppSelectField
          id={sid}
          label={sf.label}
          value={strValue}
          onChange={(v) => onStrChange(sid, v)}
          options={sf.options ?? []}
          required={sf.required}
          disabled={subDisabled}
          error={err}
        />
      ) : sf.type === "number" ? (
        <AppNumberField
          id={sid}
          label={sf.label}
          value={strValue}
          onChange={(v) => onStrChange(sid, v)}
          placeholder={sf.placeholder}
          required={sf.required}
          disabled={subDisabled}
          readOnly={readOnly}
          error={err}
          min={sf.min}
          max={sf.max}
          step={sf.integer ? 1 : (sf.numberStep ?? "any")}
        />
      ) : sf.type === "date" ? (
        <AppDateField
          id={sid}
          label={sf.label}
          value={strValue}
          onChange={(v) => onStrChange(sid, v)}
          required={sf.required}
          disabled={subDisabled}
          error={err}
        />
      ) : sf.type === "toggle" ? (
        <FormControlLabel
          disableTypography
          disabled={subDisabled}
          control={
            <Switch
              size="small"
              checked={boolValue}
              disabled={subDisabled}
              onChange={(e) => onBoolChange(sid, e.target.checked)}
            />
          }
          label={<p style={{ margin: 0, fontSize: "0.8125rem" }}>{sf.label}</p>}
        />
      ) : (
        <AppTextField
          id={sid}
          label={sf.label}
          value={strValue}
          onChange={(v) => onStrChange(sid, v)}
          placeholder={sf.placeholder}
          required={sf.required}
          disabled={subDisabled}
          readOnly={readOnly}
          error={err}
        />
      )}
    </div>
  );
}
