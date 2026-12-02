import React from "react";
import { useRef, useState, useCallback, useEffect } from "react";
import { UploadCloud, FileText, X, CheckCircle, AlertCircle, Loader2, Download } from "lucide-react";
import { formatFileSize, getFileExtension, validateFile } from "../../utils/documentFileValidation";
import {
  formatStagedFileDisplayName,
  type StagedFileCacheScope,
  type StagedFileReference,
} from "../../services/meetings/stagedFileService";

const DEFAULT_ACCEPT = [".pdf", ".jpg", ".jpeg", ".png", ".doc", ".docx", ".xls", ".xlsx"];
const DEFAULT_MAX_FILES = 5;
const DEFAULT_MAX_MB = 2;

// ── Component ─────────────────────────────────────────────────────────────────
interface AppFileUploadProps {
  id: string;
  label: string;
  value?: File[];
  onChange?: (files: File[]) => void;
  stagedFiles?: StagedFileReference[];
  onRemoveStagedFile?: (contentId: string) => void;
  stagedFileNames?: Readonly<Record<string, string>>;
  stagedFileScope?: StagedFileCacheScope;
  onDownloadStagedFile?: (ref: StagedFileReference) => void;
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
  stagedFiles = [],
  onRemoveStagedFile,
  stagedFileNames,
  stagedFileScope,
  onDownloadStagedFile,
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
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const [dragging, setDragging] = useState(false);
  const [validating, setValidating] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  const validateAndAdd = useCallback(async (incoming: File[]) => {
    if (disabledRef.current) return;
    setValidating(true);
    setErrors([]);
    const newErrors: string[] = [];
    const existing = value;
    const toAdd: File[] = [];

    for (const f of incoming) {
      if (stagedFiles.length + existing.length + toAdd.length >= maxFiles) {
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
      if (disabledRef.current) {
        setValidating(false);
        return;
      }
      if (!result.ok) {
        newErrors.push(result.error);
        continue;
      }

      toAdd.push(f);
    }

    if (!mountedRef.current) return;
    if (disabledRef.current) {
      setValidating(false);
      return;
    }
    setErrors(newErrors);
    if (toAdd.length > 0) onChange?.([...existing, ...toAdd]);
    setValidating(false);
  }, [value, stagedFiles.length, maxFiles, maxSizeMB, accept, onChange]);

  const handleInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!disabled && !validating && e.target.files) await validateAndAdd(Array.from(e.target.files));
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
    if (disabledRef.current) return;
    onChange?.(value.filter((_, i) => i !== idx));
    setErrors([]);
  };

  const totalCount = stagedFiles.length + value.length;
  const isLocked = disabled || validating;
  const atMax = totalCount >= maxFiles;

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

      {totalCount > 0 && (
        <p className="file-upload__meta">
          {totalCount} of {maxFiles} files selected
        </p>
      )}

      {totalCount > 0 && (
        <ul className="file-upload__list" aria-label="Selected files">
          {stagedFiles.map((ref) => {
            const displayName = formatStagedFileDisplayName(ref, stagedFileNames, stagedFileScope);
            return (
              <li key={ref.content_id} className="file-upload__item">
                <FileText size={16} strokeWidth={1.5} className="file-upload__item-icon" aria-hidden="true" />
                <div className="file-upload__item-main">
                  <span className="file-upload__item-name" title={displayName}>{displayName}</span>
                  <span className="file-upload__item-meta">
                    {ref.document_id} · Stored attachment
                  </span>
                </div>
                <span className="file-upload__item-status">
                  <CheckCircle size={13} strokeWidth={2} aria-hidden="true" />
                  Stored
                </span>
                {onDownloadStagedFile && (
                  <button
                    type="button"
                    className="file-upload__remove"
                    aria-label={`Download ${displayName}`}
                    disabled={disabled}
                    onClick={() => onDownloadStagedFile(ref)}
                  >
                    <Download size={13} strokeWidth={2} aria-hidden="true" />
                  </button>
                )}
                {onRemoveStagedFile && !disabled && (
                  <button
                    type="button"
                    className="file-upload__remove"
                    aria-label={`Remove ${displayName}`}
                    onClick={() => {
                      onRemoveStagedFile(ref.content_id);
                      setErrors([]);
                    }}
                  >
                    <X size={14} strokeWidth={2.5} aria-hidden="true" />
                  </button>
                )}
              </li>
            );
          })}
          {value.map((f, i) => (
            <li key={`${f.name}-${f.size}-${f.lastModified}-${i}`} className="file-upload__item">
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
                disabled={disabled}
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
