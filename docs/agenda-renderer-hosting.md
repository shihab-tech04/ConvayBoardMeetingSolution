# Host the private Agenda Maker renderer

The GitHub Pages application and Supabase Edge Functions cannot run Chromium.
This repository includes a Docker web service for the existing private
renderer. It exposes only a health check and the authenticated render endpoint.
The host receives the exact agenda content needed to produce the PDF. Choose a
host approved to process board information before enabling submissions.

## Deploy on Render with the Blueprint

Open [Deploy to Render](https://render.com/deploy?repo=https://github.com/shihab-tech04/ConvayBoardMeetingSolution).
Review the proposed free Singapore web service and confirm that Singapore is
approved for the board data before creating it. Render may require sign-in
and repository access. Free instances can sleep and are intended for testing.

The Blueprint generates `CONVAY_AGENDA_RENDER_TOKEN` privately and prompts for
`CONVAY_AGENDA_RENDER_CERTIFICATIONS`. Use the two-locale JSON described in
step 6 below. Copy the generated token directly from Render's environment
settings into the Convay Supabase Edge Function secret with the same name.
Keep it out of chat and source control. Complete steps 7–9 below after deploy.

On startup the service checks synthetic PDFs for all four templates in every
configured locale, including exact retry bytes and unauthenticated denial.
`/readyz` returns 200 only after these checks pass. The logs contain
`CONVAY_RENDER_CERTIFICATION_PASSED` and `CONVAY_RENDER_ASSETS` without secrets
or agenda content. If the checks fail, `/healthz` reports
`certification_failed`; inspect the deployment logs and configuration.

The Blueprint disables automatic deploys so a changed renderer can be
verified and certified before it serves submissions. Deploy a new image
manually after changes and repeat certification.

## Manual Render setup

1. Open https://dashboard.render.com and select **New → Web Service**.
2. Connect the GitHub repository `shihab-tech04/ConvayBoardMeetingSolution`
   and select the `main` branch. Select **Docker** as the runtime.
3. Set **Dockerfile Path** to `services/agenda-renderer/Dockerfile` and
   **Docker Build Context** to the repository root (`.`). Do not select a
   static site or a private service. Supabase needs the web service's HTTPS URL.
4. Name the service `convay-agenda-renderer`. Select a region approved for the
   board data. Render's free instances are for testing and may spin down.
   Choose a paid instance only after reviewing and accepting its costs.
5. Add `CONVAY_AGENDA_RENDER_TOKEN` as a secret environment variable. Generate
   a random value privately with `openssl rand -hex 32`. Save the same value
   as `CONVAY_AGENDA_RENDER_TOKEN` in the
   [Supabase Edge Function secrets](https://supabase.com/dashboard/project/cnrueblhgvdonplirlhv/functions/secrets).
   Never paste this value into chat, source control or a URL.
6. Add `CONVAY_AGENDA_RENDER_CERTIFICATIONS` with the following non-secret
   JSON for the current Convay tenant. Confirm the organization name first.

   ```json
   [{"tenant_id":"<TENANT_UUID>","locale":"en","rendererRevision":"convay-agenda-print-v1","organization":{"name":"Convay"}},{"tenant_id":"<TENANT_UUID>","locale":"bn","rendererRevision":"convay-agenda-print-v1","organization":{"name":"Convay"}}]
   ```

7. Deploy. Open the service URL followed by `/readyz`. It must return
   `{"status":"ready"}` with HTTP 200. The `/healthz` endpoint also works
   during initial configuration. The deployment logs show
   `CONVAY_RENDER_ASSETS` with the three SHA-256 values and Chromium version.
   These values can be shared for certification.
8. In the same Supabase secrets page, set
   `CONVAY_AGENDA_RENDER_ORIGIN` to the HTTPS service origin, for example
   `https://convay-agenda-renderer.onrender.com` if that is the assigned
   address. Use no trailing slash. Confirm `CONVAY_AGENDA_APP_ORIGIN` is
   `https://shihab-tech04.github.io`.
9. Share the service URL and the non-secret asset fingerprint with the
   administrator performing certification. They must verify the deployed
   container, certify the exact assets for both locales in SQL, and test all
   four templates and the approval flow before activating submission and
   publication. The container alone does not activate those workflows.

A new image, font, renderer revision or Chromium version requires fresh
verification and updated SQL certification. Keep the service token private
and rotate it in both services if it is exposed.

## Verify locally

From the repository root:

```sh
docker build -f services/agenda-renderer/Dockerfile -t convay-agenda-renderer .
docker run --rm convay-agenda-renderer node services/agenda-renderer/container-smoke.mjs
docker run --rm convay-agenda-renderer node services/agenda-renderer/container-entry.mjs --describe
```

The smoke test uses synthetic data and verifies both locales, four templates,
PDF reproducibility, the HTTP boundary and unauthorized requests. The GitHub
Actions workflow runs the same container test.

## Gemini setup

1. Revoke any key previously shared in chat in
   [Google AI Studio](https://aistudio.google.com/apikey), then create a
   replacement key for the intended Google project.
2. Open the [Convay Supabase secrets page](https://supabase.com/dashboard/project/cnrueblhgvdonplirlhv/functions/secrets).
   Add `CONVAY_AGENDA_AI_GEMINI_KEY` and enter the replacement value privately.
3. Confirm `CONVAY_AGENDA_AI_GEMINI_MODEL` is `gemini-3.8-flash`. The
   tenant policy permits text generation. Attachment analysis remains disabled.
4. Save and report that the key is set without sharing it. Test generation and
   applying the result to a saved draft using non-sensitive sample text.

## Schedule publication and notification recovery

The delivery schedule calls the existing service-only publication function
only when a workflow is enabled and work is due. Its migration leaves all
workflow switches unchanged.

In the Convay Supabase dashboard, open Database → Vault and create the
secret `convay_agenda_worker_service_role`. Enter the project's existing
legacy `service_role` key privately from Settings → API Keys. It must match
the Edge Function's `SUPABASE_SERVICE_ROLE_KEY`. Never paste this key into
chat, SQL files, or GitHub. Restrict dashboard access to project administrators.

After the release is certified, check the named job
`convay-agenda-delivery-tick` under Integrations → Cron. A database
administrator can inspect the scheduler state without revealing the key with
`select convay_private.studio_schedule_delivery_tick();`. It reports
`disabled`, `secret_unavailable`, `origin_unavailable`, `idle` or
`submitted`. Verify actual publication and notification receipts separately.
