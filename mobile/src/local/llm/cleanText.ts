// Pure helper: removes reasoning markup that some chat templates leak into the visible answer.

/** Drops complete <think>..</think> blocks, an unclosed <think> tail and a stray leading "</think>"
 * (the template opens the think block in the prompt, so the model only emits the closing tag). */
export function cleanModelText(text: string): string {
  let out = text;
  const close = out.search(/<\/think>/i);
  const open = out.search(/<think>/i);
  if (close !== -1 && (open === -1 || close < open)) {
    out = out.slice(close + "</think>".length);
  }
  return out
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<think>[\s\S]*$/gi, "")
    .trim();
}
