import React from "react";
import { useRef, useState, useCallback, useEffect } from "react";
import { UploadCloud, FileText, X, CheckCircle, AlertCircle, Loader2 } from "lucide-react";
import { formatFileSize, getFileExtension, validateFile } from "../../utils/documentFileValidation";

const DEFAULT_ACCEPT = [".pdf", ".jpg", ".jpeg", ".png", ".doc", ".docx", ".xls", ".xlsx"];
const DEFAULT_MAX_FILES = 5;
const DEFAULT_MAX_MB = 2;

// ── Component ─────────────────────────────────────────────────────────────────
interface AppFileUploadProps {
  id: string;
  label: string;
  value?: File[];
  onChange?: (files: File[]) => void;
  required?: boolean;
  helper?: string;
  error?: string;
  maxFiles?: number;
  maxSizeMB?: number;
  accept?: string[];
  disabled?: boolean;
}

export function AppFileUpload({
  id,
  label,
  value = [],
  onChange,
  required,
  helper,
  error,
  maxFiles = DEFAULT_MAX_FILES,
  maxSizeMB = DEFAULT_MAX_MB,
  accept = DEFAULT_ACCEPT,
  disabled,
}: AppFileUploadProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const [dragging, setDragging] = useState(false);
  const [validating, setValidating] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  const validateAndAdd = useCallback(async (incoming: File[]) => {
    setValidating(true);
    setErrors([]);
    const newErrors: string[] = [];
    const existing = value;
    const toAdd: File[] = [];

    for (const f of incoming) {
      if (existing.length + toAdd.length >= maxFiles) {
        newErrors.push(`Maximum ${maxFiles} files allowed.`);
        break;
      }

      const dup = existing.some(e => e.name === f.name && e.size === f.size && e.lastModified === f.lastModified);
      if (dup) {
        newErrors.push(`${f.name} is already selected.`);
        continue;
      }

      const result = await validateFile(f, accept, maxSizeMB);
      // FileReader may complete after navigation or a modal has closed.
      // Never update a detached React tree or fire onChange after unmount.
      if (!mountedRef.current) return;
      if (!result.ok) {
        newErrors.push(result.error);
        continue;
      }

      toAdd.push(f);
    }

    if (!mountedRef.current) return;
    setErrors(newErrors);
    if (toAdd.length > 0) onChange?.([...existing, ...toAdd]);
    setValidating(false);
  }, [value, maxFiles, maxSizeMB, accept, onChange]);

  const handleInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) await validateAndAdd(Array.from(e.target.files));
    e.target.value = "";
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (!disabled && !validating && e.dataTransfer.files) {
      await validateAndAdd(Array.from(e.dataTransfer.files));
    }
  };

  const removeFile = (idx: number) => {
    onChange?.(value.filter((_, i) => i !== idx));
    setErrors([]);
  };

  const isLocked = disabled || validating;
  const atMax = value.length >= maxFiles;

  return (
    <div className="file-upload">
      <label htmlFor={id} className="file-upload__label">
        {label}{required && <span aria-hidden="true"> *</span>}
      </label>

      <div
        className={[
          "file-upload__dropzone",
          dragging ? "file-upload__dropzone--dragging" : "",
          (isLocked || atMax) ? "file-upload__dropzone--disabled" : "",
        ].filter(Boolean).join(" ")}
        onClick={() => !isLocked && !atMax && inputRef.current?.click()}
        onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && !isLocked && !atMax) inputRef.current?.click(); }}
        onDragOver={(e) => { e.preventDefault(); if (!isLocked && !atMax) setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        role="button"
        tabIndex={isLocked || atMax ? -1 : 0}
        aria-disabled={isLocked || atMax}
        aria-busy={validating}
      >
        <input
          ref={inputRef}
          id={id}
          type="file"
          multiple={maxFiles !== 1}
          accept={accept.join(",")}
          disabled={isLocked || atMax}
          onChange={handleInputChange}
          className="file-upload__input"
          aria-label={label}
        />
        {validating
          ? <Loader2 size={28} strokeWidth={1.5} className="file-upload__icon file-upload__icon--spin" aria-hidden="true" />
          : <UploadCloud size={28} strokeWidth={1.5} className="file-upload__icon" aria-hidden="true" />
        }
        <div className="file-upload__text">
          <span className="file-upload__title">
            {validating ? "Checking files..." : "Click to upload or drag and drop"}
          </span>
          <span className="file-upload__helper">
            {helper ?? "PDF, JPG, PNG, DOC, DOCX, XLS, XLSX up to 2MB each. Max 5 files."}
          </span>
        </div>
      </div>

      {value.length > 0 && (
        <p className="file-upload__meta">
          {value.length} of {maxFiles} files selected
        </p>
      )}

      {value.length > 0 && (
        <ul className="file-upload__list" aria-label="Selected files">
          {value.map((f, i) => (
            <li key={`${f.name}-${i}`} className="file-upload__item">
              <FileText size={16} strokeWidth={1.5} className="file-upload__item-icon" aria-hidden="true" />
              <div className="file-upload__item-main">
                <span className="file-upload__item-name" title={f.name}>{f.name}</span>
                <span className="file-upload__item-meta">
                  {formatFileSize(f.size)} · {getFileExtension(f.name).toUpperCase().replace(".", "")}
                </span>
              </div>
              <span className="file-upload__item-status">
                <CheckCircle size={13} strokeWidth={2} aria-hidden="true" />
                Ready
              </span>
              <button
                type="button"
                className="file-upload__remove"
                aria-label={`Remove ${f.name}`}
                onClick={() => removeFile(i)}
              >
                <X size={14} strokeWidth={2.5} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {error && (
        <p className="file-upload__error-external" role="alert">
          <AlertCircle size={13} strokeWidth={2} aria-hidden="true" /> {error}
        </p>
      )}

      {errors.length > 0 && (
        <ul className="file-upload__errors" aria-live="polite">
          {errors.map((e, i) => (
            <li key={i} className="file-upload__error">
              <AlertCircle size={13} strokeWidth={2} aria-hidden="true" /> {e}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
