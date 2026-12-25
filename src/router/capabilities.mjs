import { getRouter } from "../config.mjs";

export function getRouterCapabilities() {
  const huawei = getRouter().type === "huawei";
  return {
    model: huawei ? "Huawei HG8145X7-10" : "ZTE F670L",
    aggregate_traffic: true,
    per_device_throughput: !huawei,
    per_device_usage: !huawei,
    device_signal: true,
    device_link_rate: huawei,
    device_blocking: huawei,
    system_health: !huawei,
    wan_status: !huawei,
  };
}
