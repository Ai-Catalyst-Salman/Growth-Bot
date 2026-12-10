import { redactPii } from "../guardrails.ts";
import { UserError } from "../knowledge/pipeline.ts";
import { buildPrompt, parseRules, type NewRule } from "../rules/core.ts";
import { unescapeSlack, type SlackLog } from "./schema.ts";

const MAX_LEARNED_RULES = 5;

/** Admin log view: every free-text field is PII-redacted (emails, phones, IDs, secrets). */
export function redactLog(log: SlackLog): SlackLog {
  const r = (s: string | null) => (s == null ? s : redactPii(s));
  return { ...log, user_message: r(log.user_message), bot_response: r(log.bot_response), human_reply: r(log.human_reply), error: r(log.error) };
}

/** Stage 3B logs + "Learn" (Slack conversation → PENDING rule candidates). Pure; I/O via LearnDeps. */

export type LearnDeps = {
  getLog(id: string): Promise<Pick<SlackLog, "user_message" | "bot_response" | "human_reply" | "learned_rule_id"> | null>;
  generate(prompt: { system: string; user: string }): Promise<string>;
  /** Inserts PENDING rules linked to the log; duplicates (any status) are skipped. Returns new ids. */
  insertPendingRules(logId: string, rules: NewRule[], userId: string): Promise<string[]>;
  /** Sets learned_rule_id only if still unset; false if another request got there first. */
  markLearned(logId: string, ruleId: string): Promise<boolean>;
};

/** The Growth Head's reply is the trusted teacher; the bot's own answer is only used if she didn't reply. */
export function learnWindow(log: { user_message: string | null; bot_response: string | null; human_reply: string | null }): string | null {
  const reply = log.human_reply?.trim() || (log.bot_response ? unescapeSlack(log.bot_response).trim() : "");
  if (!log.user_message?.trim() || !reply) return null;
  return `Question: ${log.user_message.trim()}\nAnswer (${log.human_reply?.trim() ? "Growth Head" : "assistant"}): ${reply}`.slice(0, 9000);
}

export async function learnFromLog(deps: LearnDeps, logId: string, userId: string): Promise<number> {
  const log = await deps.getLog(logId);
  if (!log) throw new UserError("Conversation not found");
  if (log.learned_rule_id) throw new UserError("Rules were already extracted from this conversation");
  const window = learnWindow(log);
  if (!window) throw new UserError("Nothing to learn yet — this conversation has no reply");

  const rules = parseRules(await deps.generate(buildPrompt(window)), window).slice(0, MAX_LEARNED_RULES);
  if (!rules.length) throw new UserError("No clear, checkable rule found in this conversation");
  const ids = await deps.insertPendingRules(logId, rules, userId);
  if (!ids.length) throw new UserError("These rules already exist — check the Approved and Rejected tabs");
  await deps.markLearned(logId, ids[0]);
  return ids.length;
}
