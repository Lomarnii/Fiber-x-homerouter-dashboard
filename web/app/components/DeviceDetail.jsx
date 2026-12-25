"use client";

import { useEffect, useState } from "react";
import Sparkline from "./Sparkline";
import Signal from "./Signal";
import { api } from "../lib/data";

const dnHash = (s) => { let h = 0; for (let i = 0; i < String(s).length; i++) h = (h * 31 + String(s).charCodeAt(i)) >>> 0; return 10 + (h % 89); };

export default function DeviceDetail({ device, capabilities = {}, onClose, onRenamed, onBlockChanged, privacy }) {
  const [history, setHistory] = useState([]);
  const [name, setName] = useState(device.name);
  const [saving, setSaving] = useState(false);
  const [wifiFilter, setWifiFilter] = useState(null);
  const [blockError, setBlockError] = useState("");
  const [blockPending, setBlockPending] = useState(false);
  const hasDeviceThroughput = capabilities.per_device_throughput !== false;
  const hasDeviceUsage = capabilities.per_device_usage !== false;
  const deviceBlocked = wifiFilter?.enabled && (wifiFilter.rules?.some((rule) => rule.mac === device.mac) ?? false);

  useEffect(() => {
    api.getDeviceHistory(device.mac, 30)
      .then((d) => setHistory(Array.isArray(d) ? d : []))
      .catch(() => {});
  }, [device.mac]);

  useEffect(() => {
    if (!capabilities.device_blocking || device.conn_type !== "wifi") return;
    let active = true;
    api.getWifiFilter()
      .then((filter) => { if (active) setWifiFilter(filter); })
      .catch((error) => { if (active) setBlockError(error.message); });
    return () => { active = false; };
  }, [device.mac, device.conn_type, capabilities.device_blocking]);

  const save = async () => {
    setSaving(true);
    await api.renameDevice(device.mac, name);
    setSaving(false);
    onRenamed?.();
    onClose();
  };

  const toggleBlock = async () => {
    const shouldBlock = !deviceBlocked;
    const warning = shouldBlock
      ? wifiFilter?.enabled
        ? `Block ${device.name} from all ${wifiFilter.ssid_count} Wi-Fi profiles? Its connection will be disconnected.`
        : `The router's Wi-Fi blacklist is currently off. This will enable it and block ${device.name} across all ${wifiFilter?.ssid_count ?? "configured"} Wi-Fi profiles.`
      : `Allow ${device.name} to reconnect by removing its Wi-Fi block?`;
    if (!window.confirm(warning)) return;

    setBlockPending(true);
    setBlockError("");
    try {
      await api.setDeviceBlocked(device.mac, shouldBlock);
      setWifiFilter(await api.getWifiFilter());
      onBlockChanged?.();
    } catch (error) {
      setBlockError(error.message);
    } finally {
      setBlockPending(false);
    }
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-grip" />
        <div className="sheet-head">
          <div>
            <div className="sheet-title">{privacy ? "Device " + dnHash(device.name) : device.name}</div>
            <div className="sheet-sub mono">{privacy ? "•••" : `${device.ip ?? "—"} · ${device.mac}`}</div>
          </div>
          <span className={`badge ${device.conn_type}`}>
            {device.conn_type === "wifi" ? `Wi-Fi ${device.band ?? ""}` : "LAN"}
          </span>
        </div>

        <div className="sheet-stats">
          {hasDeviceThroughput && <Stat label="Download now" value={fmtSpeed(device.down_kbps)} cls="down-c" />}
          {hasDeviceThroughput && <Stat label="Upload now" value={fmtSpeed(device.up_kbps)} cls="up-c" />}
          {hasDeviceUsage && <Stat label="Used today" value={fmtBytes(device.used_down_bytes + device.used_up_bytes)} />}
          {capabilities.device_signal !== false && device.conn_type === "wifi" && <Stat label="Signal" value={device.rssi == null ? "—" : `${device.rssi} dBm`} />}
          {capabilities.device_signal !== false && device.conn_type === "wifi" && <Stat label="SNR" value={device.snr == null ? "—" : `${device.snr} dB`} />}
          {capabilities.device_link_rate && device.conn_type === "wifi" && (
            <>
              <Stat label="Wi-Fi link down" value={fmtLinkRate(device.tx_rate)} cls="down-c" />
              <Stat label="Wi-Fi link up" value={fmtLinkRate(device.rx_rate)} cls="up-c" />
            </>
          )}
          {!hasDeviceThroughput && !hasDeviceUsage && (
            <p className="sheet-sub">Wi-Fi link rates are negotiated radio rates, not measured internet throughput.</p>
          )}
        </div>

        {capabilities.device_signal !== false && device.conn_type === "wifi" && (
          <div className="sheet-signal">
            <Signal rssi={device.rssi} quality={device.signal} />
            <span className="ssid">{device.ssid}</span>
          </div>
        )}

        {capabilities.device_blocking && device.conn_type === "wifi" && (
          <>
            <div className="sheet-section">Wi-Fi access</div>
            {wifiFilter && !wifiFilter.can_manage && (
              <p className="meta">Blocking is unavailable because at least one router Wi-Fi profile is not in blacklist mode.</p>
            )}
            {wifiFilter && !wifiFilter.can_block && wifiFilter.can_manage && !deviceBlocked && (
              <p className="meta">Review the router's existing MAC-filter rules before using dashboard blocking.</p>
            )}
            {wifiFilter && (
              <button
                className={deviceBlocked ? "btn-ghost wifi-unblock" : "btn-ghost wifi-block"}
                onClick={toggleBlock}
                disabled={blockPending || !wifiFilter.can_manage || (!wifiFilter.can_block && !deviceBlocked)}
              >
                {blockPending ? "Updating router…" : deviceBlocked ? "Unblock Wi-Fi device" : "Block from Wi-Fi"}
              </button>
            )}
            {!wifiFilter && !blockError && <p className="meta">Checking router filter status…</p>}
            {blockError && <p className="wifi-block-error" role="alert">{blockError}</p>}
          </>
        )}

        {hasDeviceThroughput && (!api.cloud || history.length > 0) && (
          <>
            <div className="sheet-section">Throughput · last 30 min</div>
            <div className="panel" style={{ padding: "14px 14px 10px" }}>
              <Sparkline points={history} height={90} />
            </div>
          </>
        )}

        {api.canEdit && (
          <>
            <div className="sheet-section">Rename device</div>
            <div className="rename-row">
              <input
                className="rename-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={device.hostname || device.mac}
              />
              <button className="btn-primary" onClick={save} disabled={saving}>
                {saving ? "Saving…" : "Save"}
              </button>
            </div>
          </>
        )}

        <button className="btn-ghost" onClick={onClose}>Close</button>
      </div>
    </div>
  );
}

function Stat({ label, value, cls = "" }) {
  return (
    <div className="sheet-stat">
      <div className={`v mono ${cls}`}>{value}</div>
      <div className="k">{label}</div>
    </div>
  );
}
function fmtSpeed(kbps) {
  if (!kbps) return "0 kbps";
  if (kbps >= 1000) return `${(kbps / 1000).toFixed(1)} Mbps`;
  return `${kbps} kbps`;
}
function fmtBytes(b) {
  if (!b) return "0 MB";
  const mb = b / 1048576;
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  if (mb >= 1) return `${mb.toFixed(0)} MB`;
  return `${(b / 1024).toFixed(0)} KB`;
}
function fmtLinkRate(mbps) {
  return mbps == null ? "—" : `${Number(mbps).toLocaleString()} Mbps`;
}
