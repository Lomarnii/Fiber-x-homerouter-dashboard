import test from "node:test";
import assert from "node:assert/strict";
import { parseHuaweiCalls, parseHuaweiMacFilterConfig, parseHuaweiSnapshot } from "./huawei.mjs";

function deviceRow({ ip, mac, name, status, portType }) {
  const fields = Array(20).fill("");
  fields[1] = ip;
  fields[2] = mac;
  fields[3] = "LAN1";
  fields[6] = status;
  fields[7] = portType;
  fields[9] = name;
  return `new USERDevice(${fields.map((value) => JSON.stringify(value)).join(",")});`;
}

function stationRow({ mac, band, rxRate, txRate, rssi, snr }) {
  const fields = Array(22).fill("");
  fields[0] = `InternetGatewayDevice.LANDevice.1.WLANConfiguration.${band}.AssociatedDevice.1`;
  fields[1] = mac;
  fields[3] = String(rxRate);
  fields[4] = String(txRate);
  fields[5] = String(rssi);
  fields[7] = String(snr);
  return `new stAssociatedDevice(${fields.map((value) => JSON.stringify(value)).join(",")});`;
}

test("parseHuaweiCalls skips function declarations and preserves quoted values", () => {
  const source = `function USERDevice(a,b){}; new USERDevice("one,two", "line\\nname");`;
  assert.deepEqual(parseHuaweiCalls(source, "USERDevice"), [["one,two", "line\nname"]]);
});

test("parseHuaweiSnapshot combines GPON counters and keeps only online devices", () => {
  const wanPage = [
    "function GEMStats(domain,gemId,tcontId,txPackets,txPackets_H,txBytes,txBytes_H,rxPackets,rxPackets_H,rxBytes,rxBytes_H,discard,direction,type){}",
    "new GEMStats('gpon',1,1,0,0,7,1,0,0,10,2,0,'','');",
  ].join("\n");
  const devicePage = [
    "function USERDevice(Domain,IpAddr,MacAddr,Port,IpType,DevType,DevStatus,PortType,Time,HostName,IPv4Enabled,IPv6Enabled,DeviceType,UserDevAlias,UserSpecifiedDeviceType,LeaseTimeRemaining,RealMacAddr,BrandName,OsName,X_HW_LastChgUtc){}",
    deviceRow({ ip: "192.168.1.20", mac: "00:11:22:33:44:55", name: "phone", status: "Online", portType: "WIFI" }),
    deviceRow({ ip: "192.168.1.21", mac: "00:11:22:33:44:66", name: "offline", status: "Offline", portType: "WIFI" }),
  ].join("\n");
  const stationPage = stationRow({
    mac: "00:11:22:33:44:55",
    band: 5,
    rxRate: 648,
    txRate: 720,
    rssi: -61,
    snr: 34,
  });

  const state = parseHuaweiSnapshot({ wanPage, devicePage, stationPage, ts: 1234 });
  assert.equal(state.ts, 1234);
  assert.equal(state.system.model, "Huawei HG8145X7-10");
  assert.equal(state.wan.connected, null);
  assert.deepEqual(state.ports[0], {
    port: "WAN",
    in_bytes: 4_294_967_303,
    out_bytes: 8_589_934_602,
    speed_mbps: null,
    kind: "wan",
  });
  assert.equal(state.bootUsage.down, 8_589_934_602);
  assert.equal(state.devices.length, 1);
  assert.equal(state.devices[0].hostname, "phone");
  assert.equal(state.devices[0].conn_type, "wifi");
  assert.equal(state.devices[0].band, "5 GHz");
  assert.equal(state.devices[0].rx_rate, 648);
  assert.equal(state.devices[0].tx_rate, 720);
  assert.equal(state.devices[0].rssi, -61);
  assert.equal(state.devices[0].snr, 34);
  assert.equal(state.devices[0].rx_bytes, null);
});

test("parseHuaweiMacFilterConfig reads blacklist profiles and rules", () => {
  const page = [
    'var enableFilter = "1";',
    `<input type="hidden" name="onttoken" id="onttoken" value="${"a".repeat(64)}">`,
    "function stSsidBandInfo(domain,SSIDReference,X_HW_RFBand){}",
    "function stAttachConf(domain,X_HW_MacFilterPolicy){}",
    "function stMacFilter(domain,SSIDName,DeviceName,MACAddress){}",
    "new stSsidBandInfo('InternetGatewayDevice.LANDevice.1.WLANConfiguration.1','SSID-1','2.4GHz');",
    "new stSsidBandInfo('InternetGatewayDevice.LANDevice.1.WLANConfiguration.5','SSID-5','5GHz');",
    "new stAttachConf('InternetGatewayDevice.LANDevice.1.WLANConfiguration.1','0');",
    "new stAttachConf('InternetGatewayDevice.LANDevice.1.WLANConfiguration.5','0');",
    "new stMacFilter('InternetGatewayDevice.X_HW_Security.WLANMacFilter.3','SSID-1','phone','00:11:22:33:44:55');",
  ].join("\n");

  const config = parseHuaweiMacFilterConfig(page);
  assert.equal(config.enabled, true);
  assert.equal(config.csrfToken, "a".repeat(64));
  assert.deepEqual(config.ssidIndices, ["1", "5"]);
  assert.equal(config.policies.get("1"), "0");
  assert.deepEqual(config.rules, [{
    domain: "InternetGatewayDevice.X_HW_Security.WLANMacFilter.3",
    ssidIndex: "1",
    deviceName: "phone",
    mac: "00:11:22:33:44:55",
  }]);
});

test("parseHuaweiMacFilterConfig rejects unknown rule profiles and malformed MACs", () => {
  const base = [
    'var enableFilter = "0";',
    `<input type="hidden" name="onttoken" id="onttoken" value="${"b".repeat(64)}">`,
    "function stSsidBandInfo(domain,SSIDReference,X_HW_RFBand){}",
    "function stMacFilter(domain,SSIDName,DeviceName,MACAddress){}",
    "new stSsidBandInfo('InternetGatewayDevice.LANDevice.1.WLANConfiguration.1','SSID-1','2.4GHz');",
  ].join("\n");

  assert.throws(() => parseHuaweiMacFilterConfig([
    base,
    "new stMacFilter('InternetGatewayDevice.X_HW_Security.WLANMacFilter.1','SSID-5','phone','00:11:22:33:44:55');",
  ].join("\n")), /unknown Wi-Fi profile/);
  assert.throws(() => parseHuaweiMacFilterConfig([
    base,
    "new stMacFilter('InternetGatewayDevice.X_HW_Security.WLANMacFilter.1','SSID-1','phone','invalid');",
  ].join("\n")), /invalid MAC address/);
  assert.throws(() => parseHuaweiMacFilterConfig(base.replace(/value="b{64}"/, 'value="short"')), /valid MAC-filter request token/);
});
