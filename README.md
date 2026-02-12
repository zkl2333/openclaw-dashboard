# OpenClaw Dashboard MVP

A status-focused dashboard for OpenClaw Gateway, with an Express backend and a Vite + React + Tailwind + shadcn/ui frontend.

## Features

- **Status-only**: No write/unsafe operations. Uses read-only scopes (`operator.read`).
- **Auto-refresh**: UI polls `/api/snapshot` with adjustable interval.
- **LAN accessible**: Binds to `0.0.0.0` and runs on configurable port.
- **Modern frontend stack**: Vite + React + Tailwind CSS + shadcn/ui.
- **Configurable**: Gateway URL/token/password can be updated from UI (`/api/config`).
- **Provider + Agent visibility**: Includes AI provider health/usage, local provider auth summary (e.g. CPA), and Agent activity/status panels.

## Requirements

- Node.js 18+ (tested with v22.22.0)
- OpenClaw Gateway running (default: `ws://127.0.0.1:18789`)

## Quick Start

### 1. Install dependencies

```bash
cd /home/zkl2333/openclaw-dashboard-mvp
npm install
```

### 2. Start development mode (recommended)

```bash
# Backend (nodemon) + Vite frontend
npm run dev
```

### 3. Open the dashboard

Use `http://<your-ip>:5173` in development.

### 4. Production build (optional)

```bash
npm run build
npm start
```

After build, backend will serve `dist/` on `http://<your-ip>:8787`.

Example:
```bash
# On VPS (e.g., 192.168.31.32)
curl http://192.168.31.32:8787/api/snapshot
```

## Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `8787` | HTTP server port |
| `GATEWAY_URL` | `ws://127.0.0.1:18789` | OpenClaw Gateway WebSocket URL |
| `GATEWAY_TOKEN` | empty string | Gateway auth token (startup default, can be changed from UI) |
| `GATEWAY_PASSWORD` | empty string | Gateway password (if password auth mode is enabled) |
| `OPENCLAW_BIN` | `openclaw` | Optional path to OpenClaw CLI for local provider auth snapshot (`models status --json`) |

## Architecture

### Server (`src/server.js`)

- **GatewayClient class**: Manages WebSocket connection to OpenClaw Gateway.
  - Handles frame protocol (`event`/`req`/`res`) and connect handshake (`connect.challenge` -> `connect` -> `hello-ok`).
  - Supports token/password auth and optional device auth.
  - Supports timeouts and error recovery.

- **Polling**: Server polls gateway methods every 5 seconds, caches results, and exposes via `/api/snapshot`.
- **Config API**: `/api/config` for UI-driven gateway config updates.
- **Static hosting**: Serves `dist/` when built, falls back to `public/`.

### Client (`web/`)

- Vite + React app styled with Tailwind and shadcn/ui.
- Visual dashboard cards + tables for channels, nodes, cron and logs.
- Mobile-friendly responsive layout.

## Security Notes

### Token Handling

- **Do not hardcode tokens**: Always use environment variables.
- **Restrict access**: Run behind firewall or use HTTPS if exposing to untrusted networks.
- **Rotate tokens**: If using device tokens, rotate regularly via OpenClaw CLI:
  ```bash
  openclaw device token rotate
  ```

### Network Exposure

- Binds to `0.0.0.0` by default, which allows LAN access but also means the dashboard is visible to all devices on your network.
- Consider using `iptables` or a reverse proxy (nginx/Caddy) to restrict access if needed:
  ```bash
  # Example: Only allow connections from your LAN
  iptables -A INPUT -p tcp --dport 8787 -s 192.168.1.0/24 -j ACCEPT
  iptables -A INPUT -p tcp --dport 8787 -j DROP
  ```

### Scopes

- Dashboard uses read-only scopes (`operator.read`). It cannot modify config, execute commands, or approve tool invocations.
- The token used must have at least `operator.read` scope (or higher).

## Methods Exposed

| Method | Description |
|--------|-------------|
| `health` | Gateway health status |
| `status` | General gateway status |
| `agents.list` | Agent list/basic metadata |
| `channels.status` | Channel/communication status |
| `usage.status` | Usage statistics |
| `cron.status` | Cron job status |
| `cron.list` | Cron job list (including enabled/disabled) |
| `node.list` | List of paired nodes |
| `logs.tail` | Recent log entries |

## Troubleshooting

### Connection refused

- Verify OpenClaw Gateway is running: `openclaw gateway status`
- Check `GATEWAY_URL` is correct (default: `ws://127.0.0.1:18789`)
- Ensure Gateway is not listening on a different port

### Authentication failed

- Check `GATEWAY_TOKEN` is correct (if using token auth).
- Verify the token has `operator.read` scope.
- Try authenticating via device pairing first:
  ```bash
  openclaw devices approve <device-id>
  ```

### Gateway disconnects

- Check Gateway logs: `openclaw logs tail --tail 50`
- Ensure Gateway is not restarting frequently.
- Verify network connectivity.

## Development

### Project Structure

```
openclaw-dashboard-mvp/
├── web/                     # Vite + React frontend source
│   ├── src/
│   └── index.html
├── dist/                    # Frontend build output (generated)
├── src/
│   └── server.js       # Express server + WebSocket client
├── public/
│   └── index.html      # Fallback static page
├── vite.config.mjs
├── tailwind.config.js
├── package.json        # Dependencies
└── README.md           # This file
```

### Adding/Removing Methods

Edit `src/server.js`:
1. Update `METHODS` array in `src/server.js`.
2. Update frontend rendering in `web/src/App.jsx`.

### Testing API

```bash
# Manual snapshot fetch
curl http://localhost:8787/api/snapshot | jq

# Check connection
curl http://localhost:8787/api/snapshot | jq '.connection'
```

## Future Enhancements

- [ ] Dark/Light mode toggle
- [ ] Error drill-down (click to show full error stack)
- [ ] Export snapshot to JSON/CSV
- [ ] Minimal text-only mode for mobile
- [ ] Use WebSockets for real-time updates instead of polling

## License

MIT

## Author

Created by zkl2333 as part of OpenClaw personal deployment.
