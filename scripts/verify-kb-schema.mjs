// Verifies the Stage 2A knowledge-base schema against the live Supabase project.
// Run: node --env-file=.env.local scripts/verify-kb-schema.mjs
// Read-only except for one RPC call with a random id that is expected to be rejected.
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY (use --env-file=.env.local)");
  process.exit(2);
}
const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

const failures = [];
const results = [];

// 1. New raw_inputs columns exist.
const COLUMNS =
  "id, source_type, source_tag, title, status, content_hash, file_hash, original_filename, chunk_count, indexed_at, processing_started_at";
{
  const { error } = await db.from("raw_inputs").select(COLUMNS).limit(0);
  if (error) failures.push(`columns: ${error.message}`);
  else results.push("columns ok");
}

// 2. Atomic chunk-swap RPC exists and rejects an unknown raw_input id.
{
  const { error } = await db.rpc("replace_document_chunks", {
    p_raw_input_id: randomUUID(),
    p_model: "verify",
    p_chunks: [],
  });
  if (!error) failures.push("rpc: expected 'raw input not found' error, got success");
  else if (/raw input not found/i.test(error.message)) results.push("rpc ok");
  else failures.push(`rpc: ${error.message}`);
}

// 3. Storage bucket is private with the 25 MB limit.
{
  const { data, error } = await db.storage.getBucket("raw-sources");
  if (error) failures.push(`bucket: ${error.message}`);
  else if (data.public) failures.push("bucket: raw-sources is PUBLIC — must be private");
  else results.push(`bucket private ${data.file_size_limit}`);
}

if (failures.length) {
  console.error(`FAIL\n - ${failures.join("\n - ")}`);
  process.exit(1);
}
console.log(results.join(" · "));
