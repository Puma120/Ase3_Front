// Scripted llama.rn: tests set globalThis.__llm = (params) => ({ content, tool_calls? }).
export async function initLlama(params) {
  const embedding = !!params.embedding;
  return {
    gpu: false,
    reasonNoGPU: "test",
    model: {
      desc: embedding ? "fake-embedder" : "fake-chat",
      size: 1,
      nParams: 1,
      is_recurrent: false,
      is_hybrid: false,
      chatTemplates: { jinja: { defaultCaps: { tools: true } } },
    },
    isJinjaSupported: () => true,
    async release() {},
    async clearCache() {},
    async stopCompletion() {},
    async completion(p, onToken) {
      const r = globalThis.__llm(p);
      (globalThis.__llmCalls ??= []).push(p);
      if (r.content) onToken?.({ token: r.content, accumulated_text: r.content });
      return {
        content: r.content ?? "",
        text: r.content ?? "",
        tool_calls: r.tool_calls,
        timings: { prompt_n: 1, predicted_n: 1 },
        stopped_eos: true,
      };
    },
    async embedding(text) {
      // deterministic bag-of-letters vector: similar texts score high
      const v = new Array(32).fill(0);
      for (const ch of text.toLowerCase()) v[ch.charCodeAt(0) % 32] += 1;
      const n = Math.hypot(...v) || 1;
      return { embedding: v.map((x) => x / n) };
    },
  };
}
