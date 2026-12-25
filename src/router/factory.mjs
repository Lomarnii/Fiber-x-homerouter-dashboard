import { getRouter } from "../config.mjs";
import { HuaweiRouterClient } from "./huawei.mjs";
import { RouterClient } from "./client.mjs";

export function createRouterClient(override = null) {
  const config = { ...getRouter(), ...override };
  if (config.type === "huawei") return new HuaweiRouterClient(config);
  if (config.type === "zte") return new RouterClient(config);
  throw new Error(`Unsupported router type "${config.type}". Use "zte" or "huawei".`);
}
