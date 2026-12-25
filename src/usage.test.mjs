import test from "node:test";
import assert from "node:assert/strict";
import { aggregateConsumption } from "./usage.mjs";

test("aggregate Huawei WAN usage in totals without treating it as a device", () => {
  const result = aggregateConsumption([
    { day: "2026-11-11", scope: "__wan__", kind: "wan", down_bytes: 1200, up_bytes: 300 },
    { day: "2026-11-11", scope: "00:11:22:33:44:55", kind: "wifi", down_bytes: 20, up_bytes: 10 },
  ], [], { today: "2026-11-11", month: "2026-11" });

  assert.equal(result.windows.today.total_bytes, 1530);
  assert.equal(result.windows.month.down_bytes, 1220);
  assert.equal(result.network.total_bytes, 1500);
  assert.equal(result.devices.length, 1);
  assert.equal(result.devices[0].name, "00:11:22:33:44:55");
});
