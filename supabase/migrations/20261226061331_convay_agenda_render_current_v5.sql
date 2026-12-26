-- Reconcile the v4 Agenda renderer certification with the CSS emitted by the
-- pinned production renderer image. The bundle and font fingerprints are unchanged.
-- Keep the runtime revision stable; only replace the mismatched CSS digest.
DO $migration$
DECLARE
  old_assets constant jsonb := '{"bundle_sha256":"2f64dc872a84b38e0f5ef951215816ec99295ca65aeb8de7956ec3b7c7a5a8f2","css_sha256":"80767f182bd45544fbf41266afeb4fe4ca577b582f26ead8300a0abe7c28b557","font_css_sha256":"ed7be96c178a0a4db12dd35bea03c35f2092fb41dfc7631fed69609033477573","chromium_version":"141.0.7390.37"}'::jsonb;
  new_assets constant jsonb := '{"bundle_sha256":"2f64dc872a84b38e0f5ef951215816ec99295ca65aeb8de7956ec3b7c7a5a8f2","css_sha256":"0a6a81b5762d40d30dc2b069e0f06d168e54f064c1519489d76f8ef80ba8b485","font_css_sha256":"ed7be96c178a0a4db12dd35bea03c35f2092fb41dfc7631fed69609033477573","chromium_version":"141.0.7390.37"}'::jsonb;
BEGIN
  LOCK TABLE convay_private.studio_render_certifications IN SHARE ROW EXCLUSIVE MODE;

  IF EXISTS (
    SELECT 1
    FROM convay_private.studio_render_certifications
    WHERE enabled AND renderer_revision='convay-agenda-print-v4' AND assets @> old_assets
    GROUP BY tenant_id
    HAVING count(*)<>2 OR count(*) FILTER (WHERE locale IN ('en','bn'))<>2
  ) THEN
    RAISE EXCEPTION 'Incomplete Agenda print certification locale pair';
  END IF;

  UPDATE convay_private.studio_render_certifications
  SET assets=assets||new_assets
  WHERE enabled
    AND renderer_revision='convay-agenda-print-v4'
    AND assets @> old_assets;

  IF EXISTS (
    SELECT 1
    FROM convay_private.studio_render_certifications
    WHERE enabled AND renderer_revision='convay-agenda-print-v4' AND assets @> old_assets
  ) THEN
    RAISE EXCEPTION 'A stale Agenda print certification fingerprint remains';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM convay_private.studio_render_certifications
    WHERE enabled AND renderer_revision='convay-agenda-print-v4' AND assets @> new_assets
    GROUP BY tenant_id
    HAVING count(*)<>2 OR count(*) FILTER (WHERE locale IN ('en','bn'))<>2
  ) THEN
    RAISE EXCEPTION 'Incomplete Agenda print certification pair after fingerprint reconciliation';
  END IF;
END;
$migration$;
