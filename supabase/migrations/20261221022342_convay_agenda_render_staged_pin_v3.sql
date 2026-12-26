-- Advance only the certified renderer whose staged pin identity reader changed.
-- Frozen PDFs and other tenant configurations remain untouched.
DO $migration$
DECLARE
  old_assets constant jsonb := '{"bundle_sha256":"0b0fcce52245f7afbc5da18525a1ab25a45b2b8b4a4ad23bb211c4c3fae51744","css_sha256":"a8f43ce2ca37f3297bc92e8a47c98abb94fa5af284af2cbb946ba2c6822e0705","font_css_sha256":"ed7be96c178a0a4db12dd35bea03c35f2092fb41dfc7631fed69609033477573","chromium_version":"141.0.7390.37"}'::jsonb;
  new_bundle constant text := '152a0cbbf6b9e929de85f8e85d3de01ac0552b7f431a55a78e441e772a4b604c';
BEGIN
  LOCK TABLE convay_private.studio_render_certifications IN SHARE ROW EXCLUSIVE MODE;
  IF EXISTS (
    SELECT 1 FROM convay_private.studio_render_certifications
    WHERE enabled AND renderer_revision='convay-agenda-print-v2' AND assets @> old_assets
    GROUP BY tenant_id HAVING count(*) <> 2 OR count(*) FILTER (WHERE locale IN ('en','bn')) <> 2
  ) THEN
    RAISE EXCEPTION 'Incomplete Agenda print certification pair';
  END IF;
  UPDATE convay_private.studio_render_certifications
  SET renderer_revision='convay-agenda-print-v3',
      assets=assets || jsonb_build_object('bundle_sha256',new_bundle)
  WHERE enabled AND renderer_revision='convay-agenda-print-v2' AND assets @> old_assets;
END
$migration$;
