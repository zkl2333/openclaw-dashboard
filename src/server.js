'use strict';

const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const express = require('express');
const WebSocket = require('ws');

const PORT = Number(process.env.PORT || 8787);
const BIND = '0.0.0.0';

const DEFAULT_GATEWAY_URL = process.env.GATEWAY_URL || 'ws://127.0.0.1:18789';
const DEFAULT_GATEWAY_TOKEN = process.env.GATEWAY_TOKEN || '';
const DEFAULT_GATEWAY_PASSWORD = process.env.GATEWAY_PASSWORD || '';
const DEFAULT_FORCE_DEVICE_AUTH = /^(1|true|yes)$/i.test(process.env.GATEWAY_DEVICE_AUTH || '');
const STATE_DIR = process.env.DASHBOARD_STATE_DIR || path.join(os.homedir(), '.openclaw-dashboard-mvp');
const CONFIG_PATH = path.join(STATE_DIR, 'dashboard-config.json');

const POLL_INTERVAL_MS = 5000;
const REQUEST_TIMEOUT_MS = 3500;
const HANDSHAKE_TIMEOUT_MS = 7000;
const CONNECT_DELAY_MS = 750;
const PROTOCOL_VERSION = 3;
const MAX_PAYLOAD_BYTES = 25 * 1024 * 1024;

const ROLE = 'operator';
const READ_SCOPES = ['operator.read'];
const CLIENT_ID = 'cli';
const CLIENT_MODE = 'cli';
const CLIENT_VERSION = `dashboard-mvp/${process.env.npm_package_version || 'dev'}`;
const CLIENT_DISPLAY_NAME = 'OpenClaw Dashboard';
const CLIENT_INSTANCE_ID = crypto.randomUUID();

const METHOD_CALLS = [
  { key: 'health', method: 'health' },
  { key: 'status', method: 'status' },
  { key: 'agents.list', method: 'agents.list' },
  { key: 'channels.status', method: 'channels.status' },
  { key: 'usage.status', method: 'usage.status' },
  { key: 'models.list', method: 'models.list' },
  { key: 'cron.status', method: 'cron.status' },
  { key: 'cron.list', method: 'cron.list', params: { includeDisabled: true } },
  { key: 'node.list', method: 'node.list' },
  { key: 'logs.tail', method: 'logs.tail' },
];

const OPTIONAL_METHODS = new Set(['agents.list', 'cron.list', 'models.list']);
const LOCAL_MODELS_REFRESH_MS = 60 * 1000;
const LOCAL_MODELS_TIMEOUT_MS = 5000;
const execFileAsync = promisify(execFile);

const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
function nowIso() {
  return new Date().toISOString();
}

function ensureDir(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

function loadDashboardConfig() {
  const base = {
    gatewayUrl: DEFAULT_GATEWAY_URL,
    gatewayToken: DEFAULT_GATEWAY_TOKEN,
    gatewayPassword: DEFAULT_GATEWAY_PASSWORD,
    forceDeviceAuth: DEFAULT_FORCE_DEVICE_AUTH,
  };

  try {
    if (!fs.existsSync(CONFIG_PATH)) {
      return base;
    }
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return base;
    }
    const next = { ...base };
    if (typeof parsed.gatewayUrl === 'string' && parsed.gatewayUrl.trim()) {
      next.gatewayUrl = parsed.gatewayUrl.trim();
    }
    if (typeof parsed.gatewayToken === 'string') {
      next.gatewayToken = parsed.gatewayToken;
    }
    if (typeof parsed.gatewayPassword === 'string') {
      next.gatewayPassword = parsed.gatewayPassword;
    }
    if (typeof parsed.forceDeviceAuth === 'boolean') {
      next.forceDeviceAuth = parsed.forceDeviceAuth;
    }
    return next;
  } catch {
    return base;
  }
}

function saveDashboardConfig(config) {
  const stored = {
    gatewayUrl: config.gatewayUrl,
    gatewayToken: config.gatewayToken,
    gatewayPassword: config.gatewayPassword,
    forceDeviceAuth: config.forceDeviceAuth,
    updatedAtMs: Date.now(),
  };
  ensureDir(CONFIG_PATH);
  fs.writeFileSync(CONFIG_PATH, `${JSON.stringify(stored, null, 2)}\n`, { mode: 384 });
  try {
    fs.chmodSync(CONFIG_PATH, 384);
  } catch {}
}

function getPublicConfig(config) {
  return {
    gatewayUrl: config.gatewayUrl,
    forceDeviceAuth: config.forceDeviceAuth,
    hasToken: Boolean(config.gatewayToken),
    hasPassword: Boolean(config.gatewayPassword),
  };
}

function applyConfigUpdate(current, body) {
  if (!body || typeof body !== 'object') {
    return { error: 'Invalid payload' };
  }
  const next = { ...current };

  if (Object.prototype.hasOwnProperty.call(body, 'gatewayUrl')) {
    if (typeof body.gatewayUrl !== 'string' || !body.gatewayUrl.trim()) {
      return { error: 'gatewayUrl must be a non-empty string' };
    }
    next.gatewayUrl = body.gatewayUrl.trim();
  }

  if (Object.prototype.hasOwnProperty.call(body, 'gatewayToken')) {
    if (typeof body.gatewayToken !== 'string') {
      return { error: 'gatewayToken must be a string' };
    }
    next.gatewayToken = body.gatewayToken.trim();
  }

  if (Object.prototype.hasOwnProperty.call(body, 'gatewayPassword')) {
    if (typeof body.gatewayPassword !== 'string') {
      return { error: 'gatewayPassword must be a string' };
    }
    next.gatewayPassword = body.gatewayPassword;
  }

  if (Object.prototype.hasOwnProperty.call(body, 'forceDeviceAuth')) {
    if (typeof body.forceDeviceAuth !== 'boolean') {
      return { error: 'forceDeviceAuth must be a boolean' };
    }
    next.forceDeviceAuth = body.forceDeviceAuth;
  }

  return { next };
}

function parseModelProvider(modelId) {
  if (typeof modelId !== 'string') return '';
  const value = modelId.trim();
  if (!value) return '';
  const index = value.indexOf('/');
  if (index <= 0) return '';
  return value.slice(0, index);
}

function compactLocalModelsStatus(raw) {
  const auth = raw && typeof raw === 'object' ? raw.auth : null;
  const authProviders = Array.isArray(auth?.providers) ? auth.providers : [];
  const oauthProviders = Array.isArray(auth?.oauth?.providers) ? auth.oauth.providers : [];
  const missingProvidersInUse = Array.isArray(auth?.missingProvidersInUse) ? auth.missingProvidersInUse : [];

  const oauthByProvider = new Map();
  oauthProviders.forEach((item) => {
    if (!item || typeof item !== 'object' || typeof item.provider !== 'string') return;
    oauthByProvider.set(item.provider, item);
  });

  const providers = [];
  const seen = new Set();

  authProviders.forEach((item) => {
    if (!item || typeof item !== 'object') return;
    const provider = typeof item.provider === 'string' ? item.provider.trim() : '';
    if (!provider) return;

    const profile = item.profiles && typeof item.profiles === 'object' ? item.profiles : {};
    const oauth = oauthByProvider.get(provider);
    const entry = {
      provider,
      configured: true,
      profileCount: Number(profile.count) || 0,
      oauthStatus: typeof oauth?.status === 'string' ? oauth.status : null,
      remainingMs: Number.isFinite(Number(oauth?.remainingMs)) ? Number(oauth.remainingMs) : null,
      expiresAt: Number.isFinite(Number(oauth?.expiresAt)) ? Number(oauth.expiresAt) : null,
      source: item.effective?.detail || item.effective?.kind || null,
    };
    providers.push(entry);
    seen.add(provider);
  });

  const defaultProvider = parseModelProvider(raw?.resolvedDefault || raw?.defaultModel);
  if (defaultProvider && !seen.has(defaultProvider)) {
    providers.push({
      provider: defaultProvider,
      configured: false,
      profileCount: 0,
      oauthStatus: null,
      remainingMs: null,
      expiresAt: null,
      source: 'models',
    });
  }

  missingProvidersInUse.forEach((providerRaw) => {
    const provider = typeof providerRaw === 'string' ? providerRaw.trim() : '';
    if (!provider || seen.has(provider)) return;
    providers.push({
      provider,
      configured: false,
      profileCount: 0,
      oauthStatus: 'missing',
      remainingMs: null,
      expiresAt: null,
      source: 'missingProvidersInUse',
    });
    seen.add(provider);
  });

  return {
    updatedAt: Date.now(),
    defaultModel: typeof raw?.defaultModel === 'string' ? raw.defaultModel : null,
    resolvedDefault: typeof raw?.resolvedDefault === 'string' ? raw.resolvedDefault : null,
    providers,
  };
}

let localModelsCache = {
  loadedAt: 0,
  data: null,
  error: null,
  resolvedBin: null,
};

function getOpenClawBinCandidates() {
  const homeBin = path.join(os.homedir(), '.npm-global', 'bin', 'openclaw');
  const envBin = process.env.OPENCLAW_BIN;
  const candidates = [];
  const push = (value) => {
    if (typeof value !== 'string') return;
    const trimmed = value.trim();
    if (!trimmed) return;
    if (!candidates.includes(trimmed)) candidates.push(trimmed);
  };

  push(localModelsCache.resolvedBin);
  push(envBin);
  push('openclaw');
  push(homeBin);
  return candidates;
}

async function readLocalModelsStatus() {
  const age = Date.now() - localModelsCache.loadedAt;
  if (age >= 0 && age < LOCAL_MODELS_REFRESH_MS) {
    return localModelsCache.data;
  }

  const candidates = getOpenClawBinCandidates();
  let lastErr = null;

  for (const bin of candidates) {
    try {
      const { stdout } = await execFileAsync(bin, ['models', 'status', '--json'], {
        timeout: LOCAL_MODELS_TIMEOUT_MS,
        maxBuffer: 1024 * 1024,
      });
      const trimmed = String(stdout || '').trim();
      const jsonStart = trimmed.indexOf('{');
      const payload = jsonStart >= 0 ? JSON.parse(trimmed.slice(jsonStart)) : null;
      const compact = compactLocalModelsStatus(payload || {});
      localModelsCache = {
        loadedAt: Date.now(),
        data: compact,
        error: null,
        resolvedBin: bin,
      };
      return compact;
    } catch (err) {
      lastErr = err;
    }
  }

  localModelsCache = {
    loadedAt: Date.now(),
    data: null,
    error: lastErr ? String(lastErr.message || lastErr) : 'openclaw models status failed',
    resolvedBin: localModelsCache.resolvedBin,
  };
  return null;
}

function base64UrlEncode(buf) {
  return buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function base64UrlDecode(input) {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return Buffer.from(padded, 'base64');
}

function derivePublicKeyRaw(publicKeyPem) {
  const spki = crypto.createPublicKey(publicKeyPem).export({
    type: 'spki',
    format: 'der',
  });
  if (
    spki.length === ED25519_SPKI_PREFIX.length + 32 &&
    spki.subarray(0, ED25519_SPKI_PREFIX.length).equals(ED25519_SPKI_PREFIX)
  ) {
    return spki.subarray(ED25519_SPKI_PREFIX.length);
  }
  return spki;
}

function fingerprintPublicKey(publicKeyPem) {
  const raw = derivePublicKeyRaw(publicKeyPem);
  return crypto.createHash('sha256').update(raw).digest('hex');
}

function generateIdentity() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  return {
    deviceId: fingerprintPublicKey(publicKeyPem),
    publicKeyPem,
    privateKeyPem,
  };
}

function resolveIdentityDir() {
  return path.join(STATE_DIR, 'identity');
}

function resolveDeviceIdentityPath() {
  return path.join(resolveIdentityDir(), 'device.json');
}

function resolveDeviceAuthPath() {
  return path.join(resolveIdentityDir(), 'device-auth.json');
}

function loadOrCreateDeviceIdentity(filePath = resolveDeviceIdentityPath()) {
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (
        parsed?.version === 1 &&
        typeof parsed.deviceId === 'string' &&
        typeof parsed.publicKeyPem === 'string' &&
        typeof parsed.privateKeyPem === 'string'
      ) {
        const derivedId = fingerprintPublicKey(parsed.publicKeyPem);
        if (derivedId && derivedId !== parsed.deviceId) {
          const updated = {
            ...parsed,
            deviceId: derivedId,
          };
          fs.writeFileSync(filePath, `${JSON.stringify(updated, null, 2)}\n`, { mode: 384 });
          try {
            fs.chmodSync(filePath, 384);
          } catch {}
          return {
            deviceId: derivedId,
            publicKeyPem: parsed.publicKeyPem,
            privateKeyPem: parsed.privateKeyPem,
          };
        }
        return {
          deviceId: parsed.deviceId,
          publicKeyPem: parsed.publicKeyPem,
          privateKeyPem: parsed.privateKeyPem,
        };
      }
    }
  } catch {}

  const identity = generateIdentity();
  ensureDir(filePath);
  const stored = {
    version: 1,
    deviceId: identity.deviceId,
    publicKeyPem: identity.publicKeyPem,
    privateKeyPem: identity.privateKeyPem,
    createdAtMs: Date.now(),
  };
  fs.writeFileSync(filePath, `${JSON.stringify(stored, null, 2)}\n`, { mode: 384 });
  try {
    fs.chmodSync(filePath, 384);
  } catch {}
  return identity;
}

function signDevicePayload(privateKeyPem, payload) {
  const key = crypto.createPrivateKey(privateKeyPem);
  return base64UrlEncode(crypto.sign(null, Buffer.from(payload, 'utf8'), key));
}

function publicKeyRawBase64UrlFromPem(publicKeyPem) {
  return base64UrlEncode(derivePublicKeyRaw(publicKeyPem));
}

function buildDeviceAuthPayload(params) {
  const version = params.version ?? (params.nonce ? 'v2' : 'v1');
  const scopes = params.scopes.join(',');
  const token = params.token ?? '';
  const base = [
    version,
    params.deviceId,
    params.clientId,
    params.clientMode,
    params.role,
    scopes,
    String(params.signedAtMs),
    token,
  ];
  if (version === 'v2') {
    base.push(params.nonce ?? '');
  }
  return base.join('|');
}

function normalizeScopes(scopes) {
  if (!Array.isArray(scopes)) return [];
  const out = new Set();
  for (const scope of scopes) {
    const trimmed = scope.trim();
    if (trimmed) out.add(trimmed);
  }
  return [...out].sort();
}

function readStore(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed?.version !== 1 || typeof parsed.deviceId !== 'string') return null;
    if (!parsed.tokens || typeof parsed.tokens !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeStore(filePath, store) {
  ensureDir(filePath);
  fs.writeFileSync(filePath, `${JSON.stringify(store, null, 2)}\n`, { mode: 384 });
  try {
    fs.chmodSync(filePath, 384);
  } catch {}
}

function loadDeviceAuthToken(params) {
  const store = readStore(resolveDeviceAuthPath());
  if (!store) return null;
  if (store.deviceId !== params.deviceId) return null;
  const role = params.role.trim();
  const entry = store.tokens[role];
  if (!entry || typeof entry.token !== 'string') return null;
  return entry;
}

function storeDeviceAuthToken(params) {
  const filePath = resolveDeviceAuthPath();
  const existing = readStore(filePath);
  const role = params.role.trim();
  const next = {
    version: 1,
    deviceId: params.deviceId,
    tokens: existing && existing.deviceId === params.deviceId && existing.tokens ? { ...existing.tokens } : {},
  };
  const entry = {
    token: params.token,
    role,
    scopes: normalizeScopes(params.scopes),
    updatedAtMs: Date.now(),
  };
  next.tokens[role] = entry;
  writeStore(filePath, next);
  return entry;
}

class GatewayClient {
  constructor(config) {
    this.setConfig(config);
    this.ws = null;
    this.ready = false;
    this.connectNonce = null;
    this.connectSent = false;
    this.connectTimer = null;
    this.connectingPromise = null;
    this.connectResolve = null;
    this.connectReject = null;
    this.handshakeTimer = null;
    this.pending = new Map();
    this.lastError = null;
    this.lastHelloAt = null;
    this.deviceIdentity = null;
    this.deviceAuthToken = null;
  }

  setConfig(config) {
    this.config = { ...config };
    this.url = this.config.gatewayUrl;
    this.token = this.config.gatewayToken;
    this.password = this.config.gatewayPassword;
    this.forceDeviceAuth = this.config.forceDeviceAuth;
  }

  resetConnection(reason) {
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    if (this.handshakeTimer) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
    this.connectSent = false;
    this.connectNonce = null;
    this.ready = false;
    this.lastError = null;
    if (this.ws) {
      try {
        this.ws.close(1000, reason || 'config update');
      } catch {}
    }
    this.ws = null;
    this._rejectAllPending(new Error(reason || 'gateway connection reset'));
  }

  async connect() {
    if (this.ready && this.ws && this.ws.readyState === WebSocket.OPEN) {
      return;
    }
    if (this.connectingPromise) {
      return this.connectingPromise;
    }

    this.connectingPromise = new Promise((resolve, reject) => {
      this.connectResolve = resolve;
      this.connectReject = reject;
    });

    this.connectSent = false;
    this.connectNonce = null;
    this.ready = false;

    try {
      this.ws = new WebSocket(this.url, {
        handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
        maxPayload: MAX_PAYLOAD_BYTES,
      });
    } catch (err) {
      this._failConnect(err);
      return this.connectingPromise;
    }

    this.ws.on('open', () => {
      this._queueConnect();
      this.handshakeTimer = setTimeout(() => {
        this._failConnect(new Error('Handshake timeout waiting for hello-ok'));
      }, HANDSHAKE_TIMEOUT_MS);
    });

    this.ws.on('message', (data) => {
      this._handleMessage(data);
    });

    this.ws.on('error', (err) => {
      this.lastError = err?.message || String(err);
      if (!this.ready) {
        this._failConnect(err);
      }
    });

    this.ws.on('close', (code, reason) => {
      const message = reason ? reason.toString() : `WebSocket closed (${code})`;
      this.lastError = message;
      this.ready = false;
      this._rejectAllPending(new Error(message));
      if (!this.ready) {
        this._failConnect(new Error(message));
      }
    });

    return this.connectingPromise;
  }

  request(method, params = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.ready) {
      return Promise.reject(new Error('WebSocket not connected'));
    }
    return this._sendRequest(method, params, timeoutMs);
  }

  _shouldUseDeviceAuth() {
    const hasSharedAuth = Boolean(this.token || this.password);
    return this.forceDeviceAuth || !hasSharedAuth;
  }

  _resolveAuthToken() {
    if (this._shouldUseDeviceAuth()) {
      this.deviceIdentity = this.deviceIdentity || loadOrCreateDeviceIdentity();
      this.deviceAuthToken = this.deviceAuthToken || loadDeviceAuthToken({
        deviceId: this.deviceIdentity.deviceId,
        role: ROLE,
      });
    }
    if (this.deviceAuthToken?.token) return this.deviceAuthToken.token;
    return this.token || '';
  }

  _queueConnect() {
    if (this.connectSent) return;
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = setTimeout(() => {
      this._sendConnect();
    }, CONNECT_DELAY_MS);
  }

  _sendConnect() {
    if (this.connectSent) return;
    this.connectSent = true;
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }

    const authToken = this._resolveAuthToken();
    const auth = {};
    if (authToken) auth.token = authToken;
    if (this.password) auth.password = this.password;
    const authPayload = Object.keys(auth).length > 0 ? auth : undefined;

    let device;
    if (this._shouldUseDeviceAuth()) {
      this.deviceIdentity = this.deviceIdentity || loadOrCreateDeviceIdentity();
      const signedAtMs = Date.now();
      const payload = buildDeviceAuthPayload({
        deviceId: this.deviceIdentity.deviceId,
        clientId: CLIENT_ID,
        clientMode: CLIENT_MODE,
        role: ROLE,
        scopes: READ_SCOPES,
        signedAtMs,
        token: auth.token ?? null,
        nonce: this.connectNonce ?? undefined,
      });
      device = {
        id: this.deviceIdentity.deviceId,
        publicKey: publicKeyRawBase64UrlFromPem(this.deviceIdentity.publicKeyPem),
        signature: signDevicePayload(this.deviceIdentity.privateKeyPem, payload),
        signedAt: signedAtMs,
      };
      if (this.connectNonce) {
        device.nonce = this.connectNonce;
      }
    }

    const connectParams = {
      minProtocol: PROTOCOL_VERSION,
      maxProtocol: PROTOCOL_VERSION,
      client: {
        id: CLIENT_ID,
        displayName: CLIENT_DISPLAY_NAME,
        version: CLIENT_VERSION,
        platform: process.platform,
        mode: CLIENT_MODE,
        instanceId: CLIENT_INSTANCE_ID,
      },
      auth: authPayload,
      role: ROLE,
      scopes: READ_SCOPES,
      device,
    };

    this._sendRequest('connect', connectParams, HANDSHAKE_TIMEOUT_MS)
      .then((payload) => {
        if (!payload || payload.type !== 'hello-ok') {
          throw new Error('Handshake failed: missing hello-ok');
        }
        this.ready = true;
        this.lastHelloAt = nowIso();
        if (payload.auth?.deviceToken && this.deviceIdentity) {
          this.deviceAuthToken = storeDeviceAuthToken({
            deviceId: this.deviceIdentity.deviceId,
            role: payload.auth.role ?? ROLE,
            token: payload.auth.deviceToken,
            scopes: payload.auth.scopes ?? [],
          });
        }
        if (this.handshakeTimer) {
          clearTimeout(this.handshakeTimer);
          this.handshakeTimer = null;
        }
        if (this.connectResolve) {
          this.connectResolve();
        }
        this._clearConnectPromise();
      })
      .catch((err) => {
        this._failConnect(err);
      });
  }

  _handleMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg?.type === 'event') {
      if (msg.event === 'connect.challenge') {
        const nonce = msg?.payload?.nonce;
        if (typeof nonce === 'string' && nonce.trim()) {
          this.connectNonce = nonce;
        }
        this._sendConnect();
      }
      return;
    }

    if (msg?.type === 'res' && typeof msg.id === 'string' && this.pending.has(msg.id)) {
      const pending = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (!msg.ok) {
        const errorMessage = msg.error?.message || 'Unknown gateway error';
        pending.reject(new Error(errorMessage));
      } else {
        pending.resolve(msg.payload);
      }
    }
  }

  _sendRequest(method, params, timeoutMs) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('WebSocket not connected'));
    }
    const id = crypto.randomUUID();
    const payload = {
      type: 'req',
      id,
      method,
    };
    if (params !== undefined) {
      payload.params = params;
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout calling ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify(payload));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  _failConnect(err) {
    if (this.handshakeTimer) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
    this.lastError = err?.message || String(err);
    if (this.connectReject) {
      this.connectReject(err);
    }
    this._clearConnectPromise();
  }

  _clearConnectPromise() {
    this.connectingPromise = null;
    this.connectResolve = null;
    this.connectReject = null;
  }

  _rejectAllPending(err) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(err);
    }
    this.pending.clear();
  }
}

const app = express();
app.use(express.json({ limit: '32kb' }));
let config = loadDashboardConfig();
const gateway = new GatewayClient(config);

let lastSnapshot = {
  timestamp: null,
  ok: false,
  gatewayUrl: config.gatewayUrl,
  connection: {
    state: 'disconnected',
    lastHelloAt: null,
    lastError: null,
  },
  data: {},
  errors: {},
};

let pollInFlight = false;

async function pollGateway() {
  if (pollInFlight) {
    return;
  }
  pollInFlight = true;

  const snapshot = {
    timestamp: nowIso(),
    ok: false,
    gatewayUrl: config.gatewayUrl,
    connection: {
      state: gateway.ready ? 'ready' : 'connecting',
      lastHelloAt: gateway.lastHelloAt,
      lastError: gateway.lastError,
    },
    data: {},
    errors: {},
  };

  try {
    await gateway.connect();
    snapshot.connection.state = 'ready';

    for (const call of METHOD_CALLS) {
      try {
        snapshot.data[call.key] = await gateway.request(call.method, call.params || {});
      } catch (err) {
        const message = err?.message || String(err);
        if (OPTIONAL_METHODS.has(call.key) && /unknown method|method not found/i.test(message)) {
          continue;
        }
        snapshot.errors[call.key] = message;
      }
    }

    try {
      const localModels = await readLocalModelsStatus();
      if (localModels) {
        snapshot.data['models.auth'] = localModels;
      }
    } catch {}
  } catch (err) {
    snapshot.connection.state = 'error';
    snapshot.connection.lastError = err?.message || String(err);
    snapshot.errors.connection = snapshot.connection.lastError;
  }

  snapshot.ok = Object.keys(snapshot.errors).length === 0;
  lastSnapshot = snapshot;
  pollInFlight = false;
}

app.get('/api/config', (req, res) => {
  res.json(getPublicConfig(config));
});

app.post('/api/config', (req, res) => {
  const result = applyConfigUpdate(config, req.body);
  if (result.error) {
    res.status(400).json({ error: result.error });
    return;
  }
  config = result.next;
  saveDashboardConfig(config);
  gateway.setConfig(config);
  gateway.resetConnection('config updated');
  lastSnapshot.ok = false;
  lastSnapshot.gatewayUrl = config.gatewayUrl;
  lastSnapshot.connection.state = 'connecting';
  lastSnapshot.connection.lastError = null;
  lastSnapshot.errors = {};
  res.json(getPublicConfig(config));
});

app.get('/api/snapshot', (req, res) => {
  res.json(lastSnapshot);
});

const distDir = path.join(__dirname, '..', 'dist');
const publicDir = path.join(__dirname, '..', 'public');
const frontendDir = fs.existsSync(distDir) ? distDir : publicDir;

app.use(express.static(frontendDir));

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) {
    next();
    return;
  }
  res.sendFile(path.join(frontendDir, 'index.html'));
});

app.listen(PORT, BIND, () => {
  console.log(`OpenClaw dashboard listening on http://${BIND}:${PORT}`);
  console.log(`Gateway URL: ${config.gatewayUrl}`);
});

pollGateway();
setInterval(pollGateway, POLL_INTERVAL_MS);
