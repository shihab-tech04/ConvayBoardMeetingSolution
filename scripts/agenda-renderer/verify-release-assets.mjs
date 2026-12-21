import { readFileSync, readdirSync } from "node:fs";

const dir = new URL("../../supabase/migrations/", import.meta.url);
const files = readdirSync(dir).filter(name => name.endsWith("_convay_agenda_render_staged_pin_v3.sql"));
if (files.length !== 1) throw Error("Expected one print certification migration");
const sql = readFileSync(new URL(files[0], dir), "utf8");
const old = sql.match(/old_assets constant jsonb := '([^']+)'::jsonb/);
const bundle = sql.match(/new_bundle constant text := '([0-9a-f]{64})'/);
if (!old || !bundle) throw Error("Missing certified asset fingerprints");
const expected = { ...JSON.parse(old[1]), bundle_sha256: bundle[1] };
let input = "";
for await (const chunk of process.stdin) input += chunk;
const actual = JSON.parse(input);
for (const [key, value] of Object.entries(expected)) {
  if (actual[key] !== value) throw Error("Renderer asset fingerprint differs for " + key);
}
process.stdout.write("Renderer image matches the SQL print certification.\n");
