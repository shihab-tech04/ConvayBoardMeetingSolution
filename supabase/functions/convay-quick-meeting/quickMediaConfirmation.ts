/** Grant media only after SQL confirmation. Recheck after the provider update
 * because ending or revocation can race that update. Cleanup preserves errors. */
export async function confirmQuickMedia(steps: {
  verifyPresence: () => Promise<void>;
  recordAttendance: () => Promise<void>;
  enableMedia: () => Promise<void>;
  disconnect: () => Promise<boolean>;
  markLeft: () => Promise<void>;
}): Promise<void> {
  try {
    await steps.verifyPresence();
    await steps.recordAttendance();
    await steps.enableMedia();
    await steps.recordAttendance();
  } catch (cause) {
    let disconnected = false;
    try { disconnected = await steps.disconnect(); } catch { /* Preserve the original error. */ }
    if (disconnected) {
      try { await steps.markLeft(); } catch { /* A later reconciliation can retry. */ }
    }
    throw cause;
  }
}
