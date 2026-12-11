let handler = async () => ({ type: "cancel" });

export function __setAuthSessionHandler(fn) {
  handler = fn;
}

export async function openAuthSessionAsync(url, redirectUrl) {
  return handler(url, redirectUrl);
}
