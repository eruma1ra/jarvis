// Neuronet as the part that does not sleep. A job handed over here runs in the company's cloud and waits for this Mac to pick the answer up.
export type Cloud = { submit: (job: string) => Promise<string | null>; result: (id: string) => Promise<{ running: boolean; text: string } | null> };

const json = (text: string) => { try { return JSON.parse(text); } catch { return null; } };

export const cloudId = (text: string): string | null => json(text.trim())?.jobId ?? null;

/** A finished job answers in plain text with a line about its cost. JSON means it is pending, failed or expired. */
export function cloudResult(text: string) {
  const j = json(text.trim());
  if (j?.status === "pending") return { running: true, text: "" };
  if (j) return { running: false, text: "" };
  return { running: false, text: text.replace(/\n+---\nModel:[\s\S]*$/, "").trim() };
}
