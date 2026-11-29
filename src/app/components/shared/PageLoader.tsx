import React from "react";
export function PageLoader() {
  return (
    <div className="page-loader" aria-label="Loading page" aria-live="polite">
      <div className="page-loader__spinner" aria-hidden="true" />
    </div>
  );
}
