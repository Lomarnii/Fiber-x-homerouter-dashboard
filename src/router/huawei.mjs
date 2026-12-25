import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { request as httpsRequest, Agent } from "node:https";
import { getRouter } from "../config.mjs";

const FETCH_TIMEOUT_MS = Number(process.env.ROUTER_TIMEOUT_MS ?? 8000);
const MAX_RESPONSE_BYTES = 1_000_000;
const UINT32_RANGE = 1n << 32n;
const DEVICE_FIELDS = [
  "Domain", "IpAddr", "MacAddr", "Port", "IpType", "DevType", "DevStatus", "PortType",
  "Time", "HostName", "IPv4Enabled", "IPv6Enabled", "DeviceType", "UserDevAlias",
  "UserSpecifiedDeviceType", "LeaseTimeRemaining", "RealMacAddr", "BrandName", "OsName",
  "X_HW_LastChgUtc",
];
const STATION_FIELDS = [
  "domain", "AssociatedDeviceMACAddress", "X_HW_Uptime", "X_HW_RxRate", "X_HW_TxRate",
  "X_HW_RSSI", "X_HW_Noise", "X_HW_SNR", "X_HW_SingalQuality", "X_HW_WorkingMode",
  "X_HW_WMMStatus", "X_HW_PSMode", "X_HW_HighBandFlag", "AssociatedDeviceIPAddress",
  "HW_AssociatedDevicedescriptions", "X_HW_AntennaNum", "X_HW_11kSupported",
  "X_HW_11vSupported", "X_HW_DualBandSupported", "X_HW_BeamFormingSupported",
  "X_HW_11RSupported", "X_HW_IsMultilink",
];

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function decodeString(value) {
  return value.replace(/\\(x[0-9a-f]{2}|u[0-9a-f]{4}|.)/gi, (_match, escaped) => {
    if (/^x/i.test(escaped)) return String.fromCharCode(parseInt(escaped.slice(1), 16));
    if (/^u/i.test(escaped)) return String.fromCharCode(parseInt(escaped.slice(1), 16));
    return ({ n: "\n", r: "\r", t: "\t" })[escaped] ?? escaped;
  });
}

function parseArgument(value) {
  const text = value.trim();
  if (text.length >= 2 && (text[0] === "'" || text[0] === '"') && text.at(-1) === text[0]) {
    return decodeString(text.slice(1, -1));
  }
  return text;
}

function splitArguments(source, openIndex) {
  const args = [];
  let value = "";
  let depth = 0;
  let quote = "";
  let escaped = false;
  for (let i = openIndex + 1; i < source.length; i += 1) {
    const char = source[i];
    if (escaped) {
      value += char;
      escaped = false;
      continue;
    }
    if (quote && char === "\\") {
      value += char;
      escaped = true;
      continue;
    }
    if (quote) {
      value += char;
      if (char === quote) quote = "";
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      value += char;
    } else if (char === "(" || char === "[" || char === "{") {
      depth += 1;
      value += char;
    } else if (char === ")" || char === "]" || char === "}") {
      if (char === ")" && depth === 0) {
        if (value.trim() || args.length) args.push(parseArgument(value));
        return { args, endIndex: i };
      }
      depth -= 1;
      value += char;
    } else if (char === "," && depth === 0) {
      args.push(parseArgument(value));
      value = "";
    } else {
      value += char;
    }
  }
  throw new Error("Router response contains an unterminated data row.");
}

export function parseHuaweiCalls(source, functionName) {
  const pattern = new RegExp(`\\b${escapeRegex(functionName)}\\s*\\(`, "g");
  const rows = [];
  let match;
  while ((match = pattern.exec(source))) {
    const prefix = source.slice(Math.max(0, match.index - 16), match.index);
    if (/\bfunction\s*$/.test(prefix)) continue;
    const opening = source.indexOf("(", match.index);
    const parsed = splitArguments(source, opening);
    rows.push(parsed.args);
    pattern.lastIndex = parsed.endIndex + 1;
  }
  return rows;
}

function toCounter(value, name) {
  const text = String(value ?? "");
  if (!/^\d+$/.test(text)) throw new Error(`Router returned an invalid ${name} counter.`);
  return BigInt(text);
}

function combinedCounter(low, high, name) {
  return toCounter(high, `${name} high`) * UINT32_RANGE + toCounter(low, `${name} low`);
}

function safeNumber(value, name) {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`Router ${name} counter exceeds the safe numeric range.`);
  }
  return Number(value);
}

function readGemCounters(rows) {
  const candidates = rows
    .filter((row) => row.length >= 11)
    .map((row) => {
      const upload = combinedCounter(row[5], row[6], "WAN upload");
      const download = combinedCounter(row[9], row[10], "WAN download");
      return { upload, download, weight: upload + download };
    });
  if (!candidates.length) throw new Error("Huawei router returned no GPON traffic counters.");
  candidates.sort((a, b) => (a.weight === b.weight ? 0 : a.weight > b.weight ? -1 : 1));
  return candidates[0];
}

function numericValue(value) {
  if (value == null || value === "" || !Number.isFinite(Number(value))) return null;
  return Number(value);
}

function readStations(rows) {
  const stations = new Map();
  for (const row of rows) {
    if (row.length < STATION_FIELDS.length) continue;
    const mac = String(row[1] ?? "").trim().toUpperCase();
    if (!mac) continue;
    const wlanId = String(row[0] ?? "").match(/WLANConfiguration\.(\d+)/i)?.[1];
    stations.set(mac, {
      band: wlanId === "1" ? "2.4 GHz" : wlanId === "5" ? "5 GHz" : null,
      rssi: numericValue(row[5]),
      snr: numericValue(row[7]),
      rx_rate: numericValue(row[3]),
      tx_rate: numericValue(row[4]),
    });
  }
  return stations;
}

function readDevices(rows, stationRows = []) {
  const stations = readStations(stationRows);
  const devices = new Map();
  for (const row of rows) {
    if (row.length < DEVICE_FIELDS.length || String(row[6]).toLowerCase() !== "online") continue;
    const mac = String(row[2] ?? "").trim().toUpperCase();
    if (!mac) continue;
    const type = String(row[7] ?? "").toUpperCase();
    const connType = type.includes("WIFI") || type.includes("WLAN") ? "wifi" : "lan";
    const station = connType === "wifi" ? stations.get(mac) : null;
    devices.set(mac, {
      mac,
      hostname: String(row[9] ?? "").trim() || null,
      ip: String(row[1] ?? "").trim() || null,
      conn_type: connType,
      port: connType === "lan" ? String(row[3] ?? "").trim() || null : null,
      ssid: null,
      band: station?.band ?? null,
      rssi: station?.rssi ?? null,
      snr: station?.snr ?? null,
      rx_bytes: null,
      tx_bytes: null,
      rx_rate: station?.rx_rate ?? null,
      tx_rate: station?.tx_rate ?? null,
      link_time_s: null,
    });
  }
  return [...devices.values()];
}

export function parseHuaweiSnapshot({ wanPage, devicePage, stationPage = "", ts = Date.now() }) {
  const counters = readGemCounters(parseHuaweiCalls(wanPage, "GEMStats"));
  const devices = readDevices(
    parseHuaweiCalls(devicePage, "USERDevice"),
    stationPage ? parseHuaweiCalls(stationPage, "stAssociatedDevice") : [],
  );
  const download = safeNumber(counters.download, "WAN download");
  const upload = safeNumber(counters.upload, "WAN upload");
  return {
    ts,
    system: {
      model: "Huawei HG8145X7-10",
      software: null,
      uptime_s: null,
      cpu_pct: null,
      mem_pct: null,
      flash_pct: null,
      optical_temp_c: null,
      optical_rx_dbm: null,
      optical_tx_dbm: null,
    },
    wan: { connected: null, ip: null, online_s: null },
    ports: [{ port: "WAN", in_bytes: upload, out_bytes: download, speed_mbps: null, kind: "wan" }],
    bootUsage: {
      down: download,
      up: upload,
      wired_down: null,
      wired_up: null,
      wifi_down: null,
      wifi_up: null,
    },
    devices,
  };
}

export function parseHuaweiMacFilterConfig(source) {
  const enabledMatch = source.match(/\bvar\s+enableFilter\s*=\s*["']?([01])["']?\s*;/i);
  if (!enabledMatch) throw new Error("Huawei router did not report the MAC-filter enabled state.");
  const tokenInput = source.match(/<input\b(?=[^>]*\b(?:id|name)=["']onttoken["'])[^>]*>/i)?.[0];
  const csrfToken = tokenInput?.match(/\bvalue=["']([a-f0-9]{64})["']/i)?.[1];
  if (!csrfToken) throw new Error("Huawei router did not provide a valid MAC-filter request token.");

  const ssidIndices = [...new Set(
    parseHuaweiCalls(source, "stSsidBandInfo")
      .map((row) => String(row[0] ?? "").match(/WLANConfiguration\.(\d+)/i)?.[1])
      .filter(Boolean),
  )].sort((a, b) => Number(a) - Number(b));
  if (!ssidIndices.length) throw new Error("Huawei router returned no Wi-Fi profiles for MAC filtering.");

  const policies = new Map(
    parseHuaweiCalls(source, "stAttachConf")
      .map((row) => [
        String(row[0] ?? "").match(/WLANConfiguration\.(\d+)/i)?.[1],
        String(row[1] ?? ""),
      ])
      .filter(([index, policy]) => index && policy !== ""),
  );
  const rules = parseHuaweiCalls(source, "stMacFilter").map((row) => {
    const domain = String(row[0] ?? "");
    const ssidIndex = String(row[1] ?? "").match(/SSID-(\d+)/i)?.[1];
    const mac = String(row[3] ?? "").trim().toUpperCase();
    if (!/^InternetGatewayDevice\.X_HW_Security\.WLANMacFilter\.\d+$/i.test(domain)) {
      throw new Error("Huawei router returned an invalid MAC-filter rule identifier.");
    }
    if (!ssidIndex || !ssidIndices.includes(ssidIndex)) {
      throw new Error("Huawei router returned a MAC-filter rule for an unknown Wi-Fi profile.");
    }
    if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(mac)) {
      throw new Error("Huawei router returned an invalid MAC address in its filter list.");
    }
    return {
      domain,
      ssidIndex,
      deviceName: String(row[2] ?? "").trim(),
      mac,
    };
  });

  return {
    enabled: enabledMatch[1] === "1",
    csrfToken,
    ssidIndices,
    policies,
    rules,
  };
}

function filterPoliciesAreBlacklists(config) {
  return config.ssidIndices.every((index) => config.policies.get(index) === "0");
}

function filterError(message, statusCode = 409) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function createAgent(config) {
  if (config.tlsInsecure) {
    const host = config.host.replace(/^\[|\]$/g, "").toLowerCase();
    const octets = host.split(".").map(Number);
    const privateIpv4 = isIP(host) === 4 && (
      octets[0] === 10 ||
      (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
      (octets[0] === 192 && octets[1] === 168) ||
      (octets[0] === 169 && octets[1] === 254) ||
      octets[0] === 127
    );
    const privateIpv6 = isIP(host) === 6 && (
      host === "::1" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:")
    );
    if (!privateIpv4 && !privateIpv6 && host !== "localhost" && !host.endsWith(".local")) {
      throw new Error("ROUTER_TLS_INSECURE is limited to private LAN router addresses.");
    }
    console.warn("[router] TLS certificate validation disabled for the Huawei router (ROUTER_TLS_INSECURE=1).");
    return new Agent({ rejectUnauthorized: false, keepAlive: true, maxSockets: 1 });
  }
  if (config.tlsCaFile) return new Agent({ ca: readFileSync(config.tlsCaFile), keepAlive: true, maxSockets: 1 });
  return new Agent({ keepAlive: true, maxSockets: 1 });
}

export class HuaweiRouterClient {
  constructor(override = null) {
    this.config = { ...getRouter(), ...override };
    this.agent = createAgent(this.config);
    this.cookie = "";
    this.token = "";
    this.origin = `https://${this.config.host}:${this.config.port}`;
  }

  #resetConnection() {
    this.agent.destroy();
    this.agent = createAgent(this.config);
  }

  #request(path, method = "GET", body = "") {
    if (!path.startsWith("/")) throw new Error("Router API path must be absolute.");
    const requestUrl = new URL(path, this.origin);
    const requestFile = requestUrl.searchParams.get("RequestFile");
    const referer = requestFile
      ? new URL(`/${requestFile.replace(/^\/+/, "")}`, this.origin).href
      : `${this.origin}/index.asp`;
    return new Promise((resolve, reject) => {
      const headers = {
        Accept: "text/html,application/json,text/plain,*/*",
        Connection: "keep-alive",
        Cookie: this.cookie
          ? `Cookie=body:Language:english:id=-1; ${this.cookie}`
          : "Cookie=body:Language:english:id=-1",
        Origin: this.origin,
        Referer: referer,
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/138.0 Safari/537.36",
        "X-Requested-With": "XMLHttpRequest",
      };
      if (method === "POST") {
        headers["Content-Type"] = "application/x-www-form-urlencoded; charset=UTF-8";
        headers["Content-Length"] = Buffer.byteLength(body);
      }

      const request = httpsRequest({
        hostname: this.config.host,
        port: this.config.port,
        path,
        method,
        headers,
        agent: this.agent,
        timeout: FETCH_TIMEOUT_MS,
      }, (response) => {
        const chunks = [];
        let received = 0;
        const cookies = response.headers["set-cookie"] ?? [];
        const session = cookies.find((cookie) => cookie.startsWith("CookieHttps="));
        if (session) this.cookie = session.split(";", 1)[0];
        const responseToken = response.headers["x_hw_token"] ?? response.headers["x-x_hw_token"];
        if (responseToken) this.token = String(responseToken);

        response.on("data", (chunk) => {
          received += chunk.length;
          if (received > MAX_RESPONSE_BYTES) {
            request.destroy(new Error("Huawei router response exceeded the 1 MB safety limit."));
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          const tokenInput = text.match(/<input\b(?=[^>]*\b(?:id|name)=["']onttoken["'])[^>]*>/i)?.[0];
          const pageToken = tokenInput?.match(/\bvalue=["']([a-f0-9]{64})["']/i)?.[1];
          if (pageToken) this.token = pageToken;
          if (response.statusCode < 200 || response.statusCode >= 300) {
            if (response.statusCode === 401 || response.statusCode === 403) this.#resetConnection();
            const error = new Error(`Huawei router request ${path} failed with HTTP ${response.statusCode}.`);
            error.statusCode = response.statusCode;
            reject(error);
            return;
          }
          resolve(text);
        });
      });
      request.setTimeout(FETCH_TIMEOUT_MS, () => request.destroy(new Error(`Huawei router did not respond within ${FETCH_TIMEOUT_MS} ms.`)));
      request.on("error", (error) => {
        if (["ECONNABORTED", "ECONNRESET", "EPIPE", "ENETUNREACH", "ETIMEDOUT"].includes(error.code)) {
          this.#resetConnection();
        }
        reject(error);
      });
      request.end(body);
    });
  }

  async login() {
    this.cookie = "";
    this.token = "";
    const rawToken = (await this.#request("/asp/GetRandCount.asp", "POST")).replace(/^\uFEFF/, "").trim();
    if (!/^[a-f0-9]{64}$/i.test(rawToken)) {
      throw new Error("Huawei router did not return a valid login token.");
    }
    this.token = rawToken;
    const form = new URLSearchParams({
      Language: "english",
      PassWord: Buffer.from(this.config.password, "utf8").toString("base64"),
      UserName: this.config.username,
      "x.X_HW_Token": rawToken,
    }).toString();
    const loginPage = await this.#request("/login.cgi", "POST", form);
    if (!this.cookie) throw new Error("Huawei router rejected the configured credentials.");
    const indexPage = await this.#request("/index.asp");
    if (!/\bUserName\s*=\s*["'][^"']+["']/i.test(indexPage)) {
      this.cookie = "";
      throw new Error("Huawei router did not establish an authenticated session.");
    }
    return loginPage;
  }

  async #fetchSnapshot() {
    const wanPage = await this.#request("/html/amp/ethinfo/ethinfo.asp");
    const devicePage = await this.#request("/html/bbsp/common/GetLanUserDevInfo.asp", "POST");
    const stationPage = await this.#request("/html/amp/wlaninfo/getassociateddeviceinfo.asp", "POST");
    return parseHuaweiSnapshot({ wanPage, devicePage, stationPage });
  }

  async poll() {
    if (!this.config.password) throw new Error("Router not configured yet.");
    if (!this.cookie) await this.login();
    try {
      return await this.#fetchSnapshot();
    } catch (error) {
      const sessionRejected = error.statusCode === 401 || error.statusCode === 403;
      const sessionExpired = /Huawei router returned no GPON traffic counters|Router response contains an unterminated data row/i.test(error.message);
      if (!sessionRejected && !sessionExpired) throw error;
      this.cookie = "";
      this.token = "";
      await this.login();
      return this.#fetchSnapshot();
    }
  }

  async #readMacFilterConfig() {
    if (!this.cookie) await this.login();
    try {
      const config = parseHuaweiMacFilterConfig(await this.#request("/html/bbsp/wlanmacfilter/wlanmacfilter.asp"));
      this.token = config.csrfToken;
      return config;
    } catch (error) {
      if (error.statusCode !== 401 && error.statusCode !== 403) throw error;
      this.cookie = "";
      this.token = "";
      await this.login();
      const config = parseHuaweiMacFilterConfig(await this.#request("/html/bbsp/wlanmacfilter/wlanmacfilter.asp"));
      this.token = config.csrfToken;
      return config;
    }
  }

  async #postMacFilterForm(path, values) {
    const form = new URLSearchParams({ ...values, "x.X_HW_Token": this.token }).toString();
    await this.#request(path, "POST", form);
  }

  async #removeMacFilterRules(rules) {
    if (!rules.length) return;
    const form = new URLSearchParams({ ...Object.fromEntries(rules.map((rule) => [rule.domain, ""])), "x.X_HW_Token": this.token }).toString();
    await this.#request("/del.cgi?RequestFile=html/bbsp/wlanmacfilter/wlanmacfilter.asp", "POST", form);
  }

  async getWifiFilterStatus() {
    const config = await this.#readMacFilterConfig();
    const canManage = filterPoliciesAreBlacklists(config);
    const grouped = new Map();
    for (const rule of config.rules) {
      const current = grouped.get(rule.mac) ?? { mac: rule.mac, device_name: rule.deviceName || null, ssid_count: 0 };
      current.ssid_count += 1;
      if (!current.device_name && rule.deviceName) current.device_name = rule.deviceName;
      grouped.set(rule.mac, current);
    }
    return {
      supported: true,
      enabled: config.enabled,
      ssid_count: config.ssidIndices.length,
      can_manage: canManage,
      can_block: canManage && (config.enabled || config.rules.length === 0),
      rules: [...grouped.values()],
    };
  }

  async setDeviceBlocked(mac, blocked, deviceName = "") {
    const normalizedMac = String(mac ?? "").trim().toUpperCase();
    if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(normalizedMac)) {
      throw filterError("Enter a valid device MAC address.", 400);
    }
    if (typeof blocked !== "boolean") throw filterError("A block or unblock action is required.", 400);

    const config = await this.#readMacFilterConfig();
    if (!filterPoliciesAreBlacklists(config)) {
      throw filterError("Wi-Fi MAC filtering is not set to blacklist mode on every profile. Change the router policy manually before managing blocks.");
    }
    if (blocked && !config.enabled && config.rules.length) {
      throw filterError("The router has existing MAC-filter rules while filtering is off. Enable and review them in the router before using dashboard blocking.");
    }

    const existing = config.rules.filter((rule) => rule.mac === normalizedMac);
    if (!blocked && !existing.length) {
      return { blocked: false, enabled: config.enabled };
    }

    if (blocked) {
      const covered = new Set(existing.map((rule) => rule.ssidIndex));
      const name = String(deviceName || normalizedMac).replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 64) || normalizedMac;
      try {
        for (const ssidIndex of config.ssidIndices) {
          if (covered.has(ssidIndex)) continue;
          await this.#postMacFilterForm(
            "/add.cgi?x=InternetGatewayDevice.X_HW_Security.WLANMacFilter&RequestFile=html/bbsp/wlanmacfilter/wlanmacfilter.asp",
            {
              "x.SourceMACAddress": normalizedMac,
              "x.SSIDName": `SSID-${ssidIndex}`,
              "x.DeviceName": name,
              "x.Enable": "1",
            },
          );
        }
        if (!config.enabled) {
          const prepared = await this.#readMacFilterConfig();
          if (config.ssidIndices.some((index) => !prepared.rules.some((rule) => rule.mac === normalizedMac && rule.ssidIndex === index))) {
            throw filterError("The router did not save the MAC-filter rules; global filtering was not enabled.", 502);
          }
          await this.#postMacFilterForm(
            "/set.cgi?x=InternetGatewayDevice.X_HW_Security&RequestFile=html/bbsp/wlanmacfilter/wlanmacfilter.asp",
            { "x.WlanMacFilterRight": "1" },
          );
        }
      } catch (error) {
        if (!config.enabled) {
          try {
            const partial = await this.#readMacFilterConfig();
            await this.#removeMacFilterRules(partial.rules.filter((rule) => rule.mac === normalizedMac));
            const remaining = await this.#readMacFilterConfig();
            if (remaining.rules.some((rule) => rule.mac === normalizedMac)) {
              throw filterError("The router partially applied this block; remove the remaining rule in the router interface.", 502);
            }
          } catch (cleanupError) {
            throw filterError(`The router partially applied this block and cleanup could not be verified: ${cleanupError.message}`, 502);
          }
        }
        throw error;
      }
    } else {
      await this.#removeMacFilterRules(existing);
    }

    const updated = await this.#readMacFilterConfig();
    const remaining = updated.rules.filter((rule) => rule.mac === normalizedMac);
    if (blocked && (!updated.enabled || config.ssidIndices.some((index) => !remaining.some((rule) => rule.ssidIndex === index)))) {
      throw filterError("The router did not confirm the block on every Wi-Fi profile. Check the router's MAC-filter list.", 502);
    }
    if (!blocked && remaining.length) {
      throw filterError("The router did not confirm removal of every matching block rule.", 502);
    }
    return { blocked, enabled: updated.enabled };
  }
}
