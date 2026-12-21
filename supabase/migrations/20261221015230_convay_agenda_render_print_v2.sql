-- Advance the certified print stylesheet with the current Agenda renderer.
-- Existing frozen versions and published PDFs retain their original identity.
DO $migration$
DECLARE
  old_assets constant jsonb := '{"bundle_sha256":"0b0fcce52245f7afbc5da18525a1ab25a45b2b8b4a4ad23bb211c4c3fae51744","css_sha256":"20afb8ded5978335ec30282df19c25f82881bfba5e5035d8f88cea12c7b8b536","font_css_sha256":"ed7be96c178a0a4db12dd35bea03c35f2092fb41dfc7631fed69609033477573","chromium_version":"141.0.7390.37"}'::jsonb;
  new_css constant text := 'a8f43ce2ca37f3297bc92e8a47c98abb94fa5af284af2cbb946ba2c6822e0705';
BEGIN
  LOCK TABLE convay_private.studio_render_certifications IN SHARE ROW EXCLUSIVE MODE;
  -- Both supported locales must move together for every matching tenant.
  IF EXISTS (
    SELECT 1 FROM convay_private.studio_render_certifications
    WHERE enabled AND renderer_revision = 'convay-agenda-print-v1' AND assets @> old_assets
    GROUP BY tenant_id HAVING count(*) <> 2
  ) THEN
    RAISE EXCEPTION 'Incomplete Agenda print certification pair';
  END IF;
  UPDATE convay_private.studio_render_certifications
  SET renderer_revision = 'convay-agenda-print-v2',
      assets = assets || jsonb_build_object('css_sha256', new_css)
  WHERE enabled AND renderer_revision = 'convay-agenda-print-v1' AND assets @> old_assets;
END
$migration$;
