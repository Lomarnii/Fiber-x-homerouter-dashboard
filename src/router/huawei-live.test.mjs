import test from "node:test";
import assert from "node:assert/strict";
import { getRouter } from "../config.mjs";
import { createRouterClient } from "./factory.mjs";

test("poll Huawei router using configured TLS opt-in and keep credentials private", {
  skip: process.env.HOMENETWORK_LIVE_ROUTER_TEST !== "1",
}, async () => {
  const config = getRouter();
  assert.equal(config.type, "huawei", "set ROUTER_TYPE=huawei in .env to run this live check");
  assert.equal(config.tlsInsecure, true, "set ROUTER_TLS_INSECURE=1 to trust this router's local self-signed certificate");

  const client = createRouterClient();
  await client.poll();
  client.cookie = "CookieHttps=deliberately-expired";
  const state = await client.poll();
  assert.equal(state.system.model, "Huawei HG8145X7-10");
  assert.ok(state.ts > 0);
  assert.ok(state.ports[0].in_bytes >= 0);
  assert.ok(state.ports[0].out_bytes >= 0);
  assert.ok(state.devices.length > 0);
  assert.ok(state.devices.every((device) => device.rx_bytes === null && device.tx_bytes === null));
  const wifiDevices = state.devices.filter((device) => device.conn_type === "wifi");
  assert.ok(wifiDevices.some((device) => device.rssi != null && device.snr != null));
  assert.ok(wifiDevices.some((device) => device.rx_rate != null && device.tx_rate != null));
  console.log(`Huawei live poll succeeded: ${state.devices.length} online devices; Wi-Fi signal and link rates parsed.`);
});
