// Runtime configuration for the router connection. Lets the first-run setup
// wizard save credentials without anyone editing files — stored in
// data/config.json (git-ignored). Falls back to environment variables, so the
// existing .env workflow still works unchanged.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const CONFIG_PATH = process.env.CONFIG_PATH ?? "data/config.json";

function load() {
  try {
    return JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
  } catch {
    return {};
  }
}
let cache = load();

/** Current router credentials: saved config first, then env, then defaults. */
export function getRouter() {
  const c = cache.router ?? {};
  const type = (c.type || process.env.ROUTER_TYPE || "zte").toLowerCase();
  if (type !== "zte" && type !== "huawei") {
    throw new Error(`Unsupported ROUTER_TYPE "${type}". Use "zte" or "huawei".`);
  }
  const port = Number(c.port || process.env.ROUTER_PORT || 80);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("ROUTER_PORT must be an integer between 1 and 65535.");
  }
  const tlsCaFile = process.env.ROUTER_TLS_CA_FILE || null;
  const tlsInsecure = process.env.ROUTER_TLS_INSECURE === "1";
  if (tlsCaFile && tlsInsecure) {
    throw new Error("Set either ROUTER_TLS_CA_FILE or ROUTER_TLS_INSECURE, not both.");
  }
  return {
    host: c.host || process.env.ROUTER_HOST || "192.168.1.1",
    username: c.username || process.env.ROUTER_USERNAME || "user",
    password: c.password || process.env.ROUTER_PASSWORD || null,
    type,
    port,
    tlsCaFile,
    tlsInsecure,
  };
}

/** True once we have a router password from somewhere (config or env). */
export function routerConfigured() {
  return !!getRouter().password;
}

/** Persist router credentials (from the setup wizard) to data/config.json. */
export function saveRouter({ host, username, password, type, port }) {
  cache.router = {
    host: (host || "192.168.1.1").trim(),
    username: (username || "user").trim(),
    password,
    type: type || process.env.ROUTER_TYPE || "zte",
    port: Number(port || process.env.ROUTER_PORT || 80),
  };
  mkdirSync(dirname(CONFIG_PATH), { recursive: true });
  writeFileSync(CONFIG_PATH, JSON.stringify(cache, null, 2));
  return getRouter();
}
