# Huawei HG8145X7-10

The Huawei collector reads status pages over HTTPS. The local dashboard can also
manage Wi-Fi MAC-filter rules to block or unblock a device.

## Configure

Set these values in `.env`:

```dotenv
ROUTER_TYPE=huawei
ROUTER_HOST=192.168.100.1
ROUTER_PORT=80
ROUTER_USERNAME=your-router-username
ROUTER_PASSWORD=your-router-password
```

The router presents a self-signed certificate. The secure option is to export
and verify the router certificate, then set `ROUTER_TLS_CA_FILE` to its PEM file.
If you explicitly accept the LAN risk, use:

```dotenv
ROUTER_TLS_INSECURE=1
```

This disables TLS certificate verification for the router connection and permits
a LAN man-in-the-middle to intercept router credentials and data. Do not use it
on an untrusted network. `ROUTER_TLS_CA_FILE` and `ROUTER_TLS_INSECURE` cannot
both be set. Restart the server after changing `.env`.

The setup page can also select the Huawei router, but its TLS setting must be
configured in `.env`.

## Available data

This firmware provides aggregate GPON traffic counters and connected-device
identity/status. It also exposes associated Wi-Fi station RSSI/SNR and negotiated
receive/transmit PHY link rates. The dashboard shows signal readings and labels
these separately as Wi-Fi link rates; they are not measured internet throughput.

The dashboard uses WAN counters for overall live throughput, history, and
accumulated usage. This firmware does not expose per-device byte totals or
per-device internet traffic rates. Optical readings, CPU/memory health, public IP,
and WAN connection status are unavailable through the verified read-only pages.
The dashboard hides per-device traffic fields and shows unavailable health/status
values rather than presenting zeros as measurements.

Router UI paths and telemetry availability vary by firmware; other Huawei models
are not assumed to be compatible.

## Blocking Wi-Fi devices

The local dashboard can block a connected Wi-Fi device across every Wi-Fi
profile reported by the router, and can remove its rules later from the
**Devices** tab. Blocking disconnects the device. The dashboard will not block
the machine hosting the dashboard.

The router must use blacklist mode on every Wi-Fi profile. If filtering is off
and no rules exist, the first confirmed block enables the router's global
blacklist after adding the requested device. Existing rules with filtering off,
whitelist policies, and mixed or unrecognized configurations are left unchanged
and rejected rather than automatically reconfigured. The global filter remains
enabled after the last rule is removed.

These controls are available only in the local dashboard. The router credentials
stay on the server; HTTPS certificate verification still follows the
`ROUTER_TLS_CA_FILE` / `ROUTER_TLS_INSECURE` settings above.
