-- Certify the reviewed current Agenda print bundle and stylesheet.
-- Update only complete, enabled v3 locale pairs with the exact prior assets.
DO $migration$
DECLARE
  old_assets constant jsonb := '{"bundle_sha256":"152a0cbbf6b9e929de85f8e85d3de01ac0552b7f431a55a78e441e772a4b604c","css_sha256":"a8f43ce2ca37f3297bc92e8a47c98abb94fa5af284af2cbb946ba2c6822e0705","font_css_sha256":"ed7be96c178a0a4db12dd35bea03c35f2092fb41dfc7631fed69609033477573","chromium_version":"141.0.7390.37"}'::jsonb;
  new_assets constant jsonb := '{"bundle_sha256":"2f64dc872a84b38e0f5ef951215816ec99295ca65aeb8de7956ec3b7c7a5a8f2","css_sha256":"80767f182bd45544fbf41266afeb4fe4ca577b582f26ead8300a0abe7c28b557","font_css_sha256":"ed7be96c178a0a4db12dd35bea03c35f2092fb41dfc7631fed69609033477573","chromium_version":"141.0.7390.37"}'::jsonb;
BEGIN
  LOCK TABLE convay_private.studio_render_certifications IN SHARE ROW EXCLUSIVE MODE;
  IF EXISTS (
    SELECT 1 FROM convay_private.studio_render_certifications
    WHERE enabled AND renderer_revision='convay-agenda-print-v3' AND assets @> old_assets
    GROUP BY tenant_id HAVING count(*)<>2 OR count(*) FILTER (WHERE locale IN ('en','bn'))<>2
  ) THEN RAISE EXCEPTION 'Incomplete Agenda print certification pair'; END IF;
  UPDATE convay_private.studio_render_certifications
  SET renderer_revision='convay-agenda-print-v4', assets=assets||new_assets
  WHERE enabled AND renderer_revision='convay-agenda-print-v3' AND assets @> old_assets;
END
$migration$;
