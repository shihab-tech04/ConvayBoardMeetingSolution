# Host the private Agenda Maker renderer

The GitHub Pages application and Supabase Edge Functions cannot run Chromium.
The Docker web service in `services/agenda-renderer` hosts the existing renderer.
Its public endpoint accepts only the scoped credential held in the Convay
Supabase Vault. The service image contains the credential's SHA-256 verifier,
which cannot be used as a bearer credential. The private Chromium listener
uses a separate, randomly generated process credential.

## Deploy and verify

1. Deploy the repository's `main` branch as a Docker web service using
   `services/agenda-renderer/Dockerfile` with the repository root as context.
   Use a hosting region approved for the board data. The Render Blueprint
   provides the testing configuration. Free instances can sleep.
2. Configure `CONVAY_AGENDA_RENDER_CERTIFICATIONS` on the host as the
   approved tenant's EN/BN certification JSON. Keep the existing SQL
   `studio_render_certifications` entries aligned with the deployed assets.
3. Verify `/readyz` returns HTTP 200 and `{"status":"ready"}`. Startup checks
   both locales, all four templates, exact retries and denied requests. The
   host logs only release fingerprints and certification results.
4. Set the Supabase Edge settings `CONVAY_AGENDA_RENDER_ORIGIN` and
   `CONVAY_AGENDA_APP_ORIGIN` to the approved HTTPS origins. The submission
   function reads the scoped renderer credential through a service-only RPC.
5. Verify the hosted submission, review, publication, notification and meeting
   workflows before enabling the corresponding runtime switches.

## Provisioning and rotation

The scoped-runtime migration creates random renderer and worker credentials in
Supabase Vault when absent. The production renderer verifier in
`services/agenda-renderer/production-verifier.mjs` is specific to the Convay
production project. For another project or a rotation, generate the scoped
credential in that project's Vault and update the public verifier to the
SHA-256 of the complete `Bearer ` authorization value. Deploy the matching
renderer and verify it before enabling submission. Never export or commit
the credential itself.

The scheduler calls the service-only publication endpoint using the separate
scoped worker credential. The worker can drain bounded queues and cannot
select an individual publication with that credential. Check
`convay_private.studio_schedule_delivery_tick()` and the named
`convay-agenda-delivery-tick` cron job after activation.

## Gemini

Set `CONVAY_AGENDA_AI_GEMINI_KEY` privately in Supabase Edge Secrets and
`CONVAY_AGENDA_AI_GEMINI_MODEL` to the approved model. Revoke any key
previously shared in chat. Test generation and applying the result to a
non-sensitive draft. Attachment analysis remains disabled.
