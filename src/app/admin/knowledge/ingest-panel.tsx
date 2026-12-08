"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, CardHeader, Field, Input, Notice, Select, Textarea, cn } from "@/components/ui";
import { hasIndicScript } from "@/lib/knowledge/romanize";
import { AUDIO_EXTS, LIMITS, SOURCE_TAGS, SOURCE_TAG_LABELS, type SourceTag } from "@/lib/knowledge/schema";

type Tab = "manual" | "text_file" | "voice_note";

const TABS: { id: Tab; label: string; hint: string }[] = [
  { id: "manual", label: "Paste text", hint: "SOPs, WhatsApp/Slack threads, Granola notes…" },
  { id: "text_file", label: ".txt file", hint: "UTF-8 plain text, up to 2 MB" },
  {
    id: "voice_note",
    label: "Voice note",
    hint: `${AUDIO_EXTS.map((e) => `.${e}`).join(" ")} · up to 25 MB · transcribed verbatim (Gemini, Whisper fallback), reviewed, saved as text (audio isn't kept)`,
  },
];

const AUDIO_ACCEPT = AUDIO_EXTS.map((e) => `.${e}`).join(",") + ",audio/*";

type ApiBody = { ok: boolean; message?: string; error?: string; data?: { text?: string; model?: string; romanized?: boolean } };

function mb(bytes: number) {
  return `${(bytes / 1024 / 1024).toFixed(bytes < 1024 * 1024 ? 2 : 1)} MB`;
}

function stem(name: string) {
  const i = name.lastIndexOf(".");
  return (i > 0 ? name.slice(0, i) : name).trim();
}

/** Safe .txt filename for the reviewed transcript (the server sanitises again). */
function txtFilename(base: string) {
  const clean = base.replace(/[\\/:*?"<>|\u0000-\u001F]/g, "").trim().slice(0, 100);
  return `${clean || "Voice note"}.txt`;
}

export function IngestPanel({ geminiOn }: { geminiOn: boolean; groqOn?: boolean }) {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("manual");
  const [title, setTitle] = useState("");
  const [tag, setTag] = useState<SourceTag>("sop");
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [status, setStatus] = useState<{ kind: "ok" | "error" | "info"; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);
  /** Voice note: null until transcribed; then the editable transcript. */
  const [transcript, setTranscript] = useState<string | null>(null);
  const [audioName, setAudioName] = useState("");

  // Voice notes: Gemini transcribes (Groq Whisper is only the fallback), so Gemini alone is enough.
  const blockedReason = !geminiOn ? "Turn on Google Gemini in Settings & Integrations first" : null;

  const reviewing = tab === "voice_note" && transcript !== null;
  const fileCap = tab === "voice_note" ? LIMITS.audioBytes : LIMITS.textFileBytes;
  const fileTooBig = file ? file.size > fileCap : false;
  const canSubmit =
    !pending &&
    !blockedReason &&
    (tab === "manual"
      ? title.trim().length > 0 && text.trim().length > 0
      : reviewing
        ? transcript.trim().length > 0 && transcript.length <= LIMITS.textChars
        : Boolean(file) && !fileTooBig);

  function clearFile() {
    setFile(null);
    if (fileRef.current) fileRef.current.value = "";
  }

  function switchTab(next: Tab) {
    setTab(next);
    clearFile();
    setStatus(null);
  }

  function discardTranscript() {
    setTranscript(null);
    setAudioName("");
    setStatus(null);
  }

  function transcriptBase() {
    return title.trim() || stem(audioName) || "Voice note";
  }

  function downloadTranscript() {
    if (!transcript) return;
    const url = URL.createObjectURL(new Blob([transcript], { type: "text/plain;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = txtFilename(transcriptBase());
    a.click();
    URL.revokeObjectURL(url);
  }

  function submitLabel() {
    if (tab === "manual") return pending ? "Adding…" : "Add to knowledge base";
    if (reviewing) return pending ? "Saving…" : "Add to knowledge base";
    if (tab === "voice_note") return pending ? "Transcribing…" : "Transcribe";
    return pending ? "Uploading…" : "Upload & index";
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    setStatus(null);
    startTransition(async () => {
      try {
        let res: Response;
        const transcribing = tab === "voice_note" && !reviewing;
        if (tab === "manual") {
          res = await fetch("/api/admin/knowledge/text", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title, source_tag: tag, text }),
          });
        } else if (transcribing) {
          const form = new FormData();
          form.set("file", file!);
          res = await fetch("/api/admin/knowledge/transcribe", { method: "POST", body: form });
        } else {
          // .txt upload, or the reviewed voice-note transcript saved as a .txt source.
          const upload = reviewing ? new File([transcript], txtFilename(transcriptBase()), { type: "text/plain" }) : file!;
          const form = new FormData();
          form.set("kind", "text_file");
          form.set("source_tag", tag);
          const t = reviewing ? transcriptBase() : title.trim();
          if (t) form.set("title", t);
          form.set("file", upload);
          res = await fetch("/api/admin/knowledge/upload", { method: "POST", body: form });
        }
        const body = (await res.json().catch(() => null)) as ApiBody | null;
        if (!res.ok || !body?.ok) {
          setStatus({ kind: "error", text: body?.error ?? `${transcribing ? "Transcription" : "Upload"} failed (HTTP ${res.status})` });
          return;
        }
        if (transcribing) {
          setTranscript(body.data?.text ?? "");
          setAudioName(file!.name);
          clearFile(); // the audio is not needed any more
          const via = body.data?.model ? ` with ${body.data.model}` : "";
          const roman = body.data?.romanized ? " (Hindi/Gujarati script converted to Roman Hinglish)" : "";
          setStatus({ kind: "info", text: `Transcribed${via}${roman} — fix any names, spellings or terms, then add it to the knowledge base` });
          return;
        }
        setStatus({ kind: "ok", text: reviewing ? "Transcript saved as a .txt source — indexing in the background" : (body.message ?? "Queued") });
        setTitle("");
        setText("");
        clearFile();
        if (reviewing) {
          setTranscript(null);
          setAudioName("");
        }
        router.refresh();
      } catch {
        setStatus({ kind: "error", text: "Request failed — check your connection and try again" });
      }
    });
  }

  return (
    <Card>
      <CardHeader title="Add knowledge" description={TABS.find((t) => t.id === tab)!.hint} />

      <div role="tablist" aria-label="Source type" className="mb-5 inline-flex rounded-xl border border-border bg-black/30 p-1">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => switchTab(t.id)}
            className={cn(
              "rounded-lg px-3.5 py-1.5 text-sm transition",
              tab === t.id
                ? "bg-gradient-to-r from-accent/25 to-accent-2/15 font-medium text-foreground ring-1 ring-inset ring-accent/30"
                : "text-muted hover:text-foreground",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      <form onSubmit={submit} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-[1fr_200px]">
          <Field label={tab === "manual" ? "Title" : "Title (optional — defaults to the file name)"} htmlFor="kb-title">
            <Input
              id="kb-title"
              value={title}
              maxLength={LIMITS.title}
              required={tab === "manual"}
              placeholder={tab === "manual" ? "e.g. Venue booking SOP" : "e.g. Client call — Sharma wedding"}
              onChange={(e) => setTitle(e.target.value)}
            />
          </Field>
          <Field label="Source" htmlFor="kb-tag">
            <Select id="kb-tag" value={tag} onChange={(e) => setTag(e.target.value as SourceTag)}>
              {SOURCE_TAGS.map((t) => (
                <option key={t} value={t}>
                  {SOURCE_TAG_LABELS[t]}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        {tab === "manual" ? (
          <Field
            label="Text"
            htmlFor="kb-text"
            help={
              <span className={cn(text.length > LIMITS.textChars && "text-red-300")}>
                <span className="font-mono">
                  {text.length.toLocaleString()} / {LIMITS.textChars.toLocaleString()}
                </span>{" "}
                characters
              </span>
            }
          >
            <Textarea
              id="kb-text"
              rows={10}
              value={text}
              maxLength={LIMITS.textChars}
              onChange={(e) => setText(e.target.value)}
              placeholder="Paste the content here…"
              className="font-sans"
            />
          </Field>
        ) : reviewing ? (
          <Field
            label="Transcript — review and edit before saving"
            htmlFor="kb-transcript"
            help={
              <span className={cn(transcript.length > LIMITS.textChars && "text-red-300")}>
                <span className="font-mono">
                  {audioName} · {transcript.length.toLocaleString()} / {LIMITS.textChars.toLocaleString()}
                </span>{" "}
                characters · saved as a .txt source
              </span>
            }
          >
            <Textarea
              id="kb-transcript"
              rows={12}
              value={transcript}
              maxLength={LIMITS.textChars}
              onChange={(e) => setTranscript(e.target.value)}
              className="font-sans"
            />
          </Field>
        ) : (
          <Field
            label={tab === "voice_note" ? "Audio file" : "Text file"}
            htmlFor="kb-file"
            help={file ? <span className="font-mono">{`${file.name} · ${mb(file.size)}`}</span> : undefined}
          >
            <input
              ref={fileRef}
              id="kb-file"
              type="file"
              accept={tab === "voice_note" ? AUDIO_ACCEPT : ".txt,text/plain"}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              className="block w-full cursor-pointer rounded-lg border border-dashed border-border-strong bg-black/20 p-3 text-sm text-muted file:mr-3 file:cursor-pointer file:rounded-md file:border-0 file:bg-white/[0.08] file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-foreground hover:border-accent/50"
            />
          </Field>
        )}

        {reviewing && hasIndicScript(transcript) && (
          <Notice kind="error">Some text is still in Devanagari/Gujarati script — rewrite it in Roman Hinglish before saving.</Notice>
        )}
        {fileTooBig &&<Notice kind="error">{`This file is ${mb(file!.size)} — the limit is ${mb(fileCap)}.`}</Notice>}
        {status && <Notice kind={status.kind}>{status.text}</Notice>}

        <div className="flex items-center justify-end gap-3">
          {blockedReason && <span className="text-xs text-muted">{blockedReason}</span>}
          {reviewing && (
            <>
              <Button type="button" variant="ghost" disabled={pending} onClick={discardTranscript}>
                Discard
              </Button>
              <Button type="button" variant="secondary" disabled={pending || !transcript.trim()} onClick={downloadTranscript}>
                Download .txt
              </Button>
            </>
          )}
          <Button type="submit" disabled={!canSubmit} title={blockedReason ?? undefined}>
            {submitLabel()}
          </Button>
        </div>
      </form>
    </Card>
  );
}
