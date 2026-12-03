// Verifies the Stage 2A/2B knowledge-base schema against the live Supabase project.
// Run: node --env-file=.env.local scripts/verify-kb-schema.mjs [--stats] [--probe "question"]
//   (default)  schema checks: new columns, chunk-swap RPC, private bucket
//   --stats    per-source chunk_count vs real chunk rows, 768-dim embeddings, storage objects vs file rows
//   --probe Q  embeds Q with Gemini (RETRIEVAL_QUERY, 768d) and prints the top 3 matching chunks
// Read-only except for one RPC call with a random id that is expected to be rejected.
import { createDecipheriv, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const args = process.argv.slice(2);
const wantStats = args.includes("--stats");
const probeAt = args.indexOf("--probe");
const probeQuestion = probeAt >= 0 ? args[probeAt + 1] : null;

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

// 3b. Stage 2B: rule columns, extraction state, pending-rule swap RPC.
{
  const { error: e1 } = await db
    .from("knowledge_rules")
    .select("id, status, raw_input_id, evidence, rule_hash, priority, category, reviewed_by, reviewed_at")
    .limit(0);
  const { error: e2 } = await db.from("raw_inputs").select("rules_status, rules_error, rules_started_at, rules_extracted_at").limit(0);
  if (e1 || e2) failures.push(`rules columns: ${(e1 ?? e2).message}`);
  else results.push("rules columns ok");
  const { error } = await db.rpc("replace_pending_rules", { p_raw_input_id: randomUUID(), p_rules: [] });
  if (!error) failures.push("rules rpc: expected 'raw input not found' error, got success");
  else if (/raw input not found/i.test(error.message)) results.push("rules rpc ok");
  else failures.push(`rules rpc: ${error.message}`);
}

// 4. --stats: bookkeeping matches reality.
if (wantStats) {
  const { data: sources, error } = await db.from("raw_inputs").select("id, title, status, chunk_count, storage_path").order("created_at");
  if (error) failures.push(`stats: ${error.message}`);
  for (const s of sources ?? []) {
    const { count } = await db.from("document_chunks").select("id", { count: "exact", head: true }).eq("raw_input_id", s.id);
    const { count: nullEmb } = await db
      .from("document_chunks")
      .select("id", { count: "exact", head: true })
      .eq("raw_input_id", s.id)
      .is("embedding", null);
    const { data: one } = await db.from("document_chunks").select("embedding").eq("raw_input_id", s.id).limit(1).maybeSingle();
    const dims = one?.embedding ? JSON.parse(one.embedding).length : null;
    const ok = (s.status !== "indexed" || (count === s.chunk_count && count > 0)) && !nullEmb && (dims === null || dims === 768);
    console.log(`${ok ? "ok  " : "BAD "} ${s.status.padEnd(10)} chunks ${String(s.chunk_count).padStart(3)}/${String(count).padStart(3)} dims ${dims ?? "-"}  ${s.title}`);
    if (!ok) failures.push(`stats: "${s.title}" chunk/embedding mismatch`);
  }
  // Storage objects vs file-backed rows.
  const listAll = async (prefix) => {
    const { data } = await db.storage.from("raw-sources").list(prefix, { limit: 1000 });
    const out = [];
    for (const e of data ?? []) {
      const p = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.id === null) out.push(...(await listAll(p)));
      else out.push(p);
    }
    return out;
  };
  const objects = await listAll("");
  const fileRows = (sources ?? []).filter((s) => s.storage_path).map((s) => s.storage_path);
  const orphans = objects.filter((o) => !fileRows.includes(o));
  const missing = fileRows.filter((p) => !objects.includes(p));
  console.log(`storage: ${objects.length} objects · ${fileRows.length} file rows · ${orphans.length} orphans · ${missing.length} missing`);
  if (missing.length) failures.push(`stats: ${missing.length} rows point at missing storage objects`);
  if (orphans.length) results.push(`(${orphans.length} orphan objects: ${orphans.join(", ")})`);
}

// 5. --probe: retrieval sanity check through match_document_chunks.
if (probeQuestion) {
  const { data: row } = await db.from("external_integrations").select("id, enabled, secret_ciphertext").eq("slug", "gemini").single();
  if (!row?.enabled) failures.push("probe: Gemini is switched off in Settings");
  else {
    const raw = process.env.APP_ENCRYPTION_KEY.trim();
    const key = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
    const [, iv, tag, ct] = row.secret_ciphertext.split(":");
    const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"), { authTagLength: 16 });
    d.setAAD(Buffer.from(`integration:${row.id}`, "utf8"));
    d.setAuthTag(Buffer.from(tag, "base64url"));
    const { api_key } = JSON.parse(Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8"));
    const { data: emb } = await db.from("system_settings").select("value").eq("key", "embedding").single();
    const model = emb?.value?.model ?? "gemini-embedding-001";
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:embedContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": api_key },
      body: JSON.stringify({ content: { parts: [{ text: probeQuestion }] }, taskType: "RETRIEVAL_QUERY", outputDimensionality: 768 }),
    });
    if (!res.ok) failures.push(`probe: Gemini HTTP ${res.status}`);
    else {
      const values = (await res.json()).embedding.values;
      const { data: hits, error } = await db.rpc("match_document_chunks", { query_embedding: `[${values.join(",")}]`, match_count: 3 });
      if (error) failures.push(`probe: ${error.message}`);
      for (const h of hits ?? []) console.log(`${h.similarity.toFixed(3)}  [${h.metadata?.title}] ${h.content.slice(0, 120).replace(/\s+/g, " ")}…`);
    }
  }
}

if (failures.length) {
  console.error(`FAIL\n - ${failures.join("\n - ")}`);
  process.exit(1);
}
console.log(results.join(" · "));
