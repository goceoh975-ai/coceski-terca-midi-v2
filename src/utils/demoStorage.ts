// Anti-tamper 30-minute total (one-time) DEMO storage
// Persists encoded state + integrity hash to both localStorage and IndexedDB.

export const DEMO_TOTAL_MS = 30 * 60 * 1000; // 30 minutes total
export const DEMO_SAVE_INTERVAL_MS = 5 * 1000; // save every 5 seconds
export const DEMO_CLOCK_DRIFT_LIMIT_MS = 2 * 60 * 1000; // 2 minutes max runtime drift
const CLOCK_ROLLBACK_GRACE_MS = 5 * 1000; // 5s grace for minor NTP adjustments

const LS_KEY = 'coceski-terca-demo-state-v2';
const IDB_NAME = 'coceski_terca_demo_db';
const IDB_STORE = 'state';
const IDB_KEY = 'demo';
const HASH_SALT = 'CTM::d3m0::30m::v2::9x7K!pL4';

// Universal DEMO code hash configuration (plaintext code is NEVER stored in source code).
// To change the demo code later, replace DEMO_CODE_SHA256_HASH (and DEMO_CODE_FALLBACK_HASH)
// with the salted hash of the normalized uppercase alphanumeric code (no dashes/spaces).
const DEMO_CODE_SALT = 'CTM::d3m0c0d3::v1::8pQ2!';
const DEMO_CODE_SHA256_HASH = 'cdc1c845e5cac80d4c8a1299b7c91272d9c5e6328451fd941d690cc8bcce639b';
const DEMO_CODE_FALLBACK_HASH = '989f7bf1da46c072683af3b790e9b455';
const DEMO_CODE_LS_KEY = 'coceski-terca-demo-code-v1';
const DEMO_CODE_LOCK_LS_KEY = 'coceski-terca-demo-code-lock-v1';
export const DEMO_CODE_MAX_ATTEMPTS = 3;
export const DEMO_CODE_LOCK_MS = 60 * 1000;

export type DemoTamperReason = 'clock' | 'hash';

export interface DemoState {
  usedMs: number;
  lastSeenTimestamp: number;
  tampered: boolean;
  tamperReason?: DemoTamperReason;
  version: number;
}

interface StoredDemoPayload extends DemoState {
  h: string;
}

function cyrb53(str: string, seed = 0): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 =
    Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
    Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 =
    Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
    Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

function computeDemoHash(state: DemoState): string {
  const used = Math.max(0, Math.min(DEMO_TOTAL_MS, Math.round(state.usedMs)));
  const seen = Math.max(0, Math.round(state.lastSeenTimestamp));
  const tamperedFlag = state.tampered ? '1' : '0';
  const reason = state.tamperReason || '';
  const canonical = `${HASH_SALT}|v${state.version}|u:${used}|t:${seen}|x:${tamperedFlag}|r:${reason}`;
  return cyrb53(canonical, 0x9e3779b9) + cyrb53(canonical.split('').reverse().join(''), 0x85ebca6b);
}

function encodeDemoState(state: DemoState): string {
  const normalized: DemoState = {
    usedMs: Math.max(0, Math.min(DEMO_TOTAL_MS, Math.round(state.usedMs))),
    lastSeenTimestamp: Math.max(0, Math.round(state.lastSeenTimestamp)),
    tampered: Boolean(state.tampered),
    ...(state.tamperReason ? { tamperReason: state.tamperReason } : {}),
    version: 2,
  };
  const payload: StoredDemoPayload = {
    ...normalized,
    h: computeDemoHash(normalized),
  };
  const json = JSON.stringify(payload);
  try {
    return btoa(unescape(encodeURIComponent(json)));
  } catch {
    return btoa(json);
  }
}

function decodeDemoState(raw: string): { state: DemoState; valid: boolean } {
  try {
    let json = '';
    try {
      json = decodeURIComponent(escape(atob(raw)));
    } catch {
      json = atob(raw);
    }
    const parsed = JSON.parse(json) as Partial<StoredDemoPayload>;
    if (
      !parsed ||
      typeof parsed.usedMs !== 'number' ||
      !Number.isFinite(parsed.usedMs) ||
      typeof parsed.lastSeenTimestamp !== 'number' ||
      !Number.isFinite(parsed.lastSeenTimestamp) ||
      typeof parsed.tampered !== 'boolean' ||
      typeof parsed.version !== 'number' ||
      typeof parsed.h !== 'string'
    ) {
      return {
        state: {
          usedMs: DEMO_TOTAL_MS,
          lastSeenTimestamp: Date.now(),
          tampered: true,
          tamperReason: 'hash',
          version: 2,
        },
        valid: false,
      };
    }
    const candidate: DemoState = {
      usedMs: Math.max(0, Math.min(DEMO_TOTAL_MS, Math.round(parsed.usedMs))),
      lastSeenTimestamp: Math.max(0, Math.round(parsed.lastSeenTimestamp)),
      tampered: parsed.tampered,
      ...(parsed.tamperReason === 'clock' || parsed.tamperReason === 'hash'
        ? { tamperReason: parsed.tamperReason }
        : {}),
      version: parsed.version,
    };
    const expectedHash = computeDemoHash(candidate);
    if (parsed.h !== expectedHash) {
      return {
        state: {
          usedMs: DEMO_TOTAL_MS,
          lastSeenTimestamp: Math.max(candidate.lastSeenTimestamp, Date.now()),
          tampered: true,
          tamperReason: 'hash',
          version: 2,
        },
        valid: false,
      };
    }
    return { state: candidate, valid: true };
  } catch {
    return {
      state: {
        usedMs: DEMO_TOTAL_MS,
        lastSeenTimestamp: Date.now(),
        tampered: true,
        tamperReason: 'hash',
        version: 2,
      },
      valid: false,
    };
  }
}

function readLocalStorageRaw(): string | null {
  try {
    return localStorage.getItem(LS_KEY);
  } catch {
    return null;
  }
}

function writeLocalStorageRaw(encoded: string): void {
  try {
    localStorage.setItem(LS_KEY, encoded);
  } catch {
    // ignore quota/sandbox errors
  }
}

function openDemoIdb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') {
        resolve(null);
        return;
      }
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE);
          }
        } catch {
          // ignore
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readIdbRaw(): Promise<string | null> {
  const db = await openDemoIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(IDB_KEY);
      req.onsuccess = () => {
        const val = req.result;
        resolve(typeof val === 'string' ? val : null);
      };
      req.onerror = () => resolve(null);
      tx.oncomplete = () => {
        try {
          db.close();
        } catch {
          // ignore
        }
      };
    } catch {
      try {
        db.close();
      } catch {
        // ignore
      }
      resolve(null);
    }
  });
}

async function writeIdbRaw(encoded: string): Promise<void> {
  const db = await openDemoIdb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      store.put(encoded, IDB_KEY);
      tx.oncomplete = () => {
        try {
          db.close();
        } catch {
          // ignore
        }
        resolve();
      };
      tx.onerror = () => {
        try {
          db.close();
        } catch {
          // ignore
        }
        resolve();
      };
    } catch {
      try {
        db.close();
      } catch {
        // ignore
      }
      resolve();
    }
  });
}

export function saveDemoState(state: DemoState): void {
  const encoded = encodeDemoState(state);
  writeLocalStorageRaw(encoded);
  void writeIdbRaw(encoded);
}

export function loadDemoStateSync(): DemoState {
  const now = Date.now();
  const lsRaw = readLocalStorageRaw();
  if (!lsRaw) {
    return {
      usedMs: 0,
      lastSeenTimestamp: now,
      tampered: false,
      version: 2,
    };
  }
  const decoded = decodeDemoState(lsRaw);
  if (!decoded.valid) {
    saveDemoState(decoded.state);
    return decoded.state;
  }
  const st = decoded.state;
  if (st.lastSeenTimestamp > 0 && now + CLOCK_ROLLBACK_GRACE_MS < st.lastSeenTimestamp) {
    const flagged: DemoState = {
      ...st,
      usedMs: DEMO_TOTAL_MS,
      tampered: true,
      tamperReason: 'clock',
    };
    saveDemoState(flagged);
    return flagged;
  }
  return {
    ...st,
    lastSeenTimestamp: Math.max(st.lastSeenTimestamp, now),
  };
}

export async function loadAndReconcileDemoState(
  trustedTimeMs?: number
): Promise<DemoState> {
  const now = typeof trustedTimeMs === 'number' && Number.isFinite(trustedTimeMs)
    ? trustedTimeMs
    : Date.now();

  const lsRaw = readLocalStorageRaw();
  const idbRaw = await readIdbRaw();

  const candidates: DemoState[] = [];
  let anyInvalid = false;

  if (lsRaw !== null) {
    const d = decodeDemoState(lsRaw);
    if (!d.valid) anyInvalid = true;
    candidates.push(d.state);
  }
  if (idbRaw !== null) {
    const d = decodeDemoState(idbRaw);
    if (!d.valid) anyInvalid = true;
    candidates.push(d.state);
  }

  let merged: DemoState;
  if (candidates.length === 0) {
    merged = {
      usedMs: 0,
      lastSeenTimestamp: now,
      tampered: false,
      version: 2,
    };
    saveDemoState(merged);
    return merged;
  }

  if (anyInvalid) {
    const maxSeen = Math.max(
      now,
      ...candidates.map((c) => c.lastSeenTimestamp)
    );
    merged = {
      usedMs: DEMO_TOTAL_MS,
      lastSeenTimestamp: maxSeen,
      tampered: true,
      tamperReason: 'hash',
      version: 2,
    };
    saveDemoState(merged);
    return merged;
  }

  const maxUsed = Math.max(...candidates.map((c) => c.usedMs));
  const maxSeen = Math.max(...candidates.map((c) => c.lastSeenTimestamp));
  const anyTampered = candidates.some((c) => c.tampered);
  const existingReason = candidates.find((c) => c.tamperReason)?.tamperReason;

  merged = {
    usedMs: anyTampered ? DEMO_TOTAL_MS : Math.min(DEMO_TOTAL_MS, maxUsed),
    lastSeenTimestamp: maxSeen,
    tampered: anyTampered,
    ...(existingReason ? { tamperReason: existingReason } : {}),
    version: 2,
  };

  if (!merged.tampered && merged.lastSeenTimestamp > 0 && now + CLOCK_ROLLBACK_GRACE_MS < merged.lastSeenTimestamp) {
    merged = {
      ...merged,
      usedMs: DEMO_TOTAL_MS,
      tampered: true,
      tamperReason: 'clock',
    };
  } else {
    merged.lastSeenTimestamp = Math.max(merged.lastSeenTimestamp, now);
  }

  // Always write merged state back to both localStorage and IndexedDB so deleting one restores it
  saveDemoState(merged);
  return merged;
}

export async function fetchServerTimeMs(): Promise<number | null> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return null;
  }
  const tryUrl = async (url: string): Promise<number | null> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const res = await fetch(url, {
        method: 'HEAD',
        cache: 'no-store',
        signal: controller.signal,
      });
      const dateHeader = res.headers.get('date');
      if (dateHeader) {
        const parsed = Date.parse(dateHeader);
        if (Number.isFinite(parsed) && parsed > 1700000000000) {
          return parsed;
        }
      }
      return null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    const sameOrigin = window.location.href.split('#')[0];
    if (sameOrigin.startsWith('http://') || sameOrigin.startsWith('https://')) {
      const t = await tryUrl(sameOrigin);
      if (t !== null) return t;
    }
  } catch {
    // ignore
  }
  return null;
}

export function formatDemoClock(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const ss = String(totalSec % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export function normalizeDemoCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

async function computeDemoCodeSha256(normalizedCode: string): Promise<string | null> {
  try {
    if (typeof crypto === 'undefined' || !crypto.subtle) return null;
    const data = new TextEncoder().encode(`${DEMO_CODE_SALT}:${normalizedCode}`);
    const buf = await crypto.subtle.digest('SHA-256', data);
    const bytes = new Uint8Array(buf);
    let hex = '';
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return hex;
  } catch {
    return null;
  }
}

function computeDemoCodeFallbackHash(normalizedCode: string): string {
  const input = `${DEMO_CODE_SALT}:${normalizedCode}`;
  return cyrb53(input, 0x9e3779b9) + cyrb53(input.split('').reverse().join(''), 0x85ebca6b);
}

export function hasSavedDemoCode(): boolean {
  try {
    const saved = localStorage.getItem(DEMO_CODE_LS_KEY);
    if (!saved) return false;
    return (
      saved === `sha256:${DEMO_CODE_SHA256_HASH}` ||
      saved === `cyrb:${DEMO_CODE_FALLBACK_HASH}`
    );
  } catch {
    return false;
  }
}

export async function verifyAndSaveDemoCode(rawInput: string): Promise<boolean> {
  const normalized = normalizeDemoCode(rawInput);
  if (!normalized) return false;

  const sha = await computeDemoCodeSha256(normalized);
  if (sha !== null) {
    if (sha === DEMO_CODE_SHA256_HASH) {
      try {
        localStorage.setItem(DEMO_CODE_LS_KEY, `sha256:${sha}`);
      } catch {
        // ignore storage errors
      }
      clearDemoCodeLock();
      return true;
    }
    return false;
  }

  const fb = computeDemoCodeFallbackHash(normalized);
  if (fb === DEMO_CODE_FALLBACK_HASH) {
    try {
      localStorage.setItem(DEMO_CODE_LS_KEY, `cyrb:${fb}`);
    } catch {
      // ignore storage errors
    }
    clearDemoCodeLock();
    return true;
  }
  return false;
}

export interface DemoCodeLockState {
  attempts: number;
  lockUntilMs: number;
}

export function getDemoCodeLockState(): DemoCodeLockState {
  try {
    const raw = localStorage.getItem(DEMO_CODE_LOCK_LS_KEY);
    if (!raw) return { attempts: 0, lockUntilMs: 0 };
    const parsed = JSON.parse(raw) as Partial<DemoCodeLockState>;
    const attempts =
      typeof parsed.attempts === 'number' && Number.isFinite(parsed.attempts)
        ? Math.max(0, Math.floor(parsed.attempts))
        : 0;
    const lockUntilMs =
      typeof parsed.lockUntilMs === 'number' && Number.isFinite(parsed.lockUntilMs)
        ? Math.max(0, Math.floor(parsed.lockUntilMs))
        : 0;
    if (lockUntilMs > 0 && Date.now() >= lockUntilMs) {
      clearDemoCodeLock();
      return { attempts: 0, lockUntilMs: 0 };
    }
    return { attempts, lockUntilMs };
  } catch {
    return { attempts: 0, lockUntilMs: 0 };
  }
}

export function recordDemoCodeFailure(): DemoCodeLockState & { lockedNow: boolean } {
  const prev = getDemoCodeLockState();
  const nextAttempts = prev.attempts + 1;
  if (nextAttempts >= DEMO_CODE_MAX_ATTEMPTS) {
    const nextState: DemoCodeLockState = {
      attempts: 0,
      lockUntilMs: Date.now() + DEMO_CODE_LOCK_MS,
    };
    try {
      localStorage.setItem(DEMO_CODE_LOCK_LS_KEY, JSON.stringify(nextState));
    } catch {
      // ignore
    }
    return { ...nextState, lockedNow: true };
  }
  const nextState: DemoCodeLockState = {
    attempts: nextAttempts,
    lockUntilMs: 0,
  };
  try {
    localStorage.setItem(DEMO_CODE_LOCK_LS_KEY, JSON.stringify(nextState));
  } catch {
    // ignore
  }
  return { ...nextState, lockedNow: false };
}

export function clearDemoCodeLock(): void {
  try {
    localStorage.removeItem(DEMO_CODE_LOCK_LS_KEY);
  } catch {
    // ignore
  }
}
