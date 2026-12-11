// Node loader hooks for tests: stub native modules and resolve extensionless TS imports.
const SHIMS = {
  "@op-engineering/op-sqlite": "./opSqliteShim.mjs",
  "llama.rn": "./llamaShim.mjs",
  "expo-file-system": "./fileSystemShim.mjs",
  "expo-crypto": "./expoCryptoShim.mjs",
  "expo-web-browser": "./expoWebBrowserShim.mjs",
  "expo-secure-store": "./expoSecureStoreShim.mjs",
};

export async function resolve(spec, ctx, next) {
  if (/config\/embeddedEnv$/.test(spec)) {
    return { url: new URL("./embeddedEnvShim.mjs", import.meta.url).href, shortCircuit: true };
  }
  if (SHIMS[spec]) {
    return { url: new URL(SHIMS[spec], import.meta.url).href, shortCircuit: true };
  }
  try {
    return await next(spec, ctx);
  } catch (e) {
    if (spec.startsWith(".")) {
      for (const suffix of [".ts", "/index.ts"]) {
        try {
          return await next(spec + suffix, ctx);
        } catch {
          // try next
        }
      }
    }
    throw e;
  }
}
