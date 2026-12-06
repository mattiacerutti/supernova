import {homedir} from "node:os";
import {join, resolve} from "node:path";
import {registerBunOAuthFlows} from "@earendil-works/pi-ai/bun-oauth";

function resolveDataRoot(): string {
  const home = process.env.SUPERNOVA_HOME?.trim() || join(homedir(), ".supernova");
  if (home === "~") return homedir();
  if (home.startsWith("~/") || home.startsWith("~\\")) return join(homedir(), home.slice(2));
  return resolve(home);
}

export const DATA_ROOT = resolveDataRoot();

/** pi-ai loads OAuth flows through dynamic imports a bundler cannot follow; the static loaders must be registered. */
registerBunOAuthFlows();
