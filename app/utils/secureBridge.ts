/**
 * Puente de seguridad, almacenamiento secreto y guardia anti-tamper del reloj
 * para VigADN (Web/Tauri Desktop, iOS y Android).
 *
 * Contratos IPC opcionales con el repositorio de Tauri (Rust):
 * Cuando el equipo de Tauri habilite estos comandos en `invoke_handler`, la app
 * los utilizará automáticamente sin requerir cambios adicionales en el frontend:
 * - `secure_get({ key })` -> `string | null` (Keychain / Windows Credential Manager / Stronghold)
 * - `secure_set({ key, value })` -> `void`
 * - `secure_delete({ key })` -> `void`
 * - `wipe_all_local_data({ preserveDeviceTokens })` -> `void`
 * - `check_session_online({ token })` -> `{ status: number; access_expires_at?: string | null; server_time_ms?: number }`
 * - `set_updater_session({ token, currentVersion })` -> `void` (API v20: Bearer token post-login para GET /api/app-update)
 * - `clear_updater_session()` -> `void` (API v20: limpia el Bearer token del updater al cerrar sesión o revocar)
 */

import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import localforage from "localforage";

export const MAX_OFFLINE_MS = 24 * 60 * 60 * 1000; // 24 horas máximas sin validación online
export const CLOCK_ROLLBACK_TOLERANCE_MS = 15 * 60 * 1000; // 15 min tolerancia NTP / deriva normal de Windows
export const LAST_SEEN_STORAGE_KEY = "vigadn_last_seen_at";
export const PENDING_CLIENTS_KEY_PREFIX = "clientes_pending_";
export const CLIENTS_DB_OWNER_KEY = "clientes_db_owner";

export interface TauriSessionCheckResult {
  status: number;
  access_expires_at?: string | null;
  server_time_ms?: number;
}

export interface OfflineWindowEvaluation {
  valid: boolean;
  reason?: "missing_login_time" | "offline_expired" | "clock_rollback";
  lastKnownMs: number;
}

const isWebPlatform = (): boolean =>
  typeof Platform !== "undefined" && Platform?.OS === "web";

type TauriInvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

const getTauriInvoke = (): TauriInvokeFn | null => {
  if (typeof window === "undefined") return null;
  const win = window as any;
  if (typeof win.__TAURI_INTERNALS__?.invoke === "function") {
    return (cmd, args) => win.__TAURI_INTERNALS__.invoke(cmd, args);
  }
  if (typeof win.__TAURI__?.core?.invoke === "function") {
    return (cmd, args) => win.__TAURI__.core.invoke(cmd, args);
  }
  if (typeof win.__TAURI__?.tauri?.invoke === "function") {
    return (cmd, args) => win.__TAURI__.tauri.invoke(cmd, args);
  }
  return null;
};

/**
 * Indica si la app se está ejecutando dentro del runtime nativo de Tauri.
 */
export const isTauriRuntime = (): boolean => getTauriInvoke() !== null;

/**
 * Invoca un comando IPC de Tauri de forma segura.
 * Retorna `{ handled: false }` si no estamos en Tauri o si el comando aún no existe en Rust.
 */
export const invokeTauriCommand = async <T = unknown>(
  cmd: string,
  args?: Record<string, unknown>
): Promise<{ handled: boolean; value?: T }> => {
  const invoke = getTauriInvoke();
  if (!invoke) return { handled: false };
  try {
    const value = (await invoke(cmd, args)) as T;
    return { handled: true, value };
  } catch {
    return { handled: false };
  }
};

/**
 * Almacenamiento base unificado (`localforage` en Web/Desktop, `AsyncStorage` en iOS/Android).
 */
export const appStorage = {
  getItem: async <T = string>(key: string): Promise<T | null> => {
    if (isWebPlatform()) return localforage.getItem<T>(key);
    const val = await AsyncStorage.getItem(key);
    return (val as any) as T;
  },
  setItem: async (key: string, value: string): Promise<void> => {
    if (isWebPlatform()) {
      await localforage.setItem(key, value);
      return;
    }
    await AsyncStorage.setItem(key, value);
  },
  removeItem: async (key: string): Promise<void> => {
    if (isWebPlatform()) {
      await localforage.removeItem(key);
      return;
    }
    await AsyncStorage.removeItem(key);
  },
};

/**
 * Almacenamiento para secretos (`advisor_session`, `vigadn_device_tokens`, marca de reloj).
 * En Tauri utiliza automáticamente el llavero/almacén cifrado nativo de Rust (`secure_get`/`secure_set`/`secure_delete`)
 * cuando está disponible, migrando cualquier copia previa desde `localforage`.
 */
export const secureStorage = {
  getItem: async (key: string): Promise<string | null> => {
    if (isWebPlatform() && isTauriRuntime()) {
      const nativeRes = await invokeTauriCommand<string | null>("secure_get", { key });
      if (nativeRes.handled) {
        if (typeof nativeRes.value === "string" && nativeRes.value.length > 0) {
          return nativeRes.value;
        }
        // Migración transparente desde localforage -> almacén nativo Rust si existía valor previo
        const legacy = await localforage.getItem<string>(key).catch(() => null);
        if (typeof legacy === "string" && legacy.length > 0) {
          const migrated = await invokeTauriCommand("secure_set", { key, value: legacy });
          if (migrated.handled) {
            await localforage.removeItem(key).catch(() => {});
          }
          return legacy;
        }
        return null;
      }
    }
    return appStorage.getItem<string>(key);
  },

  setItem: async (key: string, value: string): Promise<void> => {
    if (isWebPlatform() && isTauriRuntime()) {
      const nativeRes = await invokeTauriCommand("secure_set", { key, value });
      if (nativeRes.handled) {
        // Garantizar que no quede copia en claro en IndexedDB
        await localforage.removeItem(key).catch(() => {});
        return;
      }
    }
    await appStorage.setItem(key, value);
  },

  removeItem: async (key: string): Promise<void> => {
    if (isWebPlatform() && isTauriRuntime()) {
      await invokeTauriCommand("secure_delete", { key });
    }
    await appStorage.removeItem(key);
  },
};

/**
 * Solicita a Tauri la validación de sesión desde Rust (con TLS pinning y reloj confiable)
 * si el comando `check_session_online` está disponible en el binario nativo.
 */
export const verifySessionWithTauri = async (
  token: string
): Promise<TauriSessionCheckResult | null> => {
  if (!isWebPlatform() || !isTauriRuntime() || !token) return null;
  const res = await invokeTauriCommand<TauriSessionCheckResult>("check_session_online", {
    token,
  });
  if (res.handled && res.value && typeof res.value.status === "number") {
    return res.value;
  }
  return null;
};

/**
 * Notifica opcionalmente al runtime nativo de Tauri el token de sesión vigente (solo tras login
 * exitoso y únicamente para los 5 roles habilitados en API Desktop v20) para que el updater nativo
 * envíe `Authorization: Bearer <token>` a `GET /api/app-update` y `GET /api/app-update/download`.
 * Es un no-op seguro fuera de Tauri o si el comando aún no existe en Rust.
 */
export const syncUpdaterSessionWithTauri = async (params: {
  token: string;
  currentVersion: string;
}): Promise<boolean> => {
  if (!isWebPlatform() || !isTauriRuntime()) return false;
  const token = typeof params.token === "string" ? params.token.trim() : "";
  const currentVersion =
    typeof params.currentVersion === "string"
      ? params.currentVersion.trim().replace(/^v(?=\d)/i, "")
      : "";
  if (
    !token ||
    /\s/.test(token) ||
    !currentVersion ||
    currentVersion.length > 32 ||
    /\s/.test(currentVersion)
  ) {
    return false;
  }
  const res = await invokeTauriCommand("set_updater_session", {
    token,
    currentVersion,
  });
  return res.handled;
};

/**
 * Notifica opcionalmente a Tauri que limpie el token de sesión del updater nativo
 * (en logout, expiración, revocación o cuando el rol no está entre los 5 permitidos por API v20).
 */
export const clearUpdaterSessionWithTauri = async (): Promise<boolean> => {
  if (!isWebPlatform() || !isTauriRuntime()) return false;
  const res = await invokeTauriCommand("clear_updater_session");
  return res.handled;
};

/**
 * Solicita limpieza nativa del WebView/Stronghold en Tauri y limpia cualquier rastro
 * de `sessionStorage` en Web/Desktop.
 */
export const wipeNativeStorage = async (options?: {
  preserveDeviceTokens?: boolean;
}): Promise<void> => {
  const preserveDeviceTokens = options?.preserveDeviceTokens !== false;

  if (isWebPlatform() && isTauriRuntime()) {
    await invokeTauriCommand("wipe_all_local_data", {
      preserveDeviceTokens,
    });
  }

  if (isWebPlatform() && typeof window !== "undefined") {
    try {
      window.sessionStorage?.clear();
    } catch {
      // Ignorar si sessionStorage no está disponible o bloqueado
    }
  }
};

/**
 * Hash determinístico (64 bits en hexadecimal, FNV-1a doble) del correo normalizado
 * para aislar claves locales por cuenta sin exponer el correo en claro en los nombres de clave.
 */
export const getAccountStorageHash = (email?: string): string => {
  const normalized = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (!normalized) return "";

  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < normalized.length; i++) {
    const code = normalized.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + ((i + 1) & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
};

export const getPendingClientsKeyForAccount = (email?: string): string | null => {
  const hash = getAccountStorageHash(email);
  return hash ? `${PENDING_CLIENTS_KEY_PREFIX}${hash}` : null;
};

/**
 * Extrae el timestamp en milisegundos del header HTTP `Date` de una respuesta del servidor.
 */
export const parseServerDateHeaderMs = (headers: any): number | null => {
  if (!headers) return null;
  let raw: string | null = null;
  if (typeof headers.get === "function") {
    raw = headers.get("date") ?? headers.get("Date") ?? null;
  } else if (typeof headers === "object") {
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === "date" && typeof v === "string") {
        raw = v;
        break;
      }
    }
  }
  if (!raw) return null;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

/**
 * Lee la marca de tiempo monotónica almacenada localmente.
 */
export const readMonotonicTimestamp = async (): Promise<number> => {
  try {
    const raw = await secureStorage.getItem(LAST_SEEN_STORAGE_KEY);
    if (!raw) return 0;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
};

/**
 * Actualiza la marca de tiempo monotónica local (solo avanza hacia adelante durante la sesión).
 * Si `resetBaseline` es `true` (p. ej. tras un login fresco confirmado por el servidor),
 * recalibra la marca al reloj actual para evitar bloqueos falsos por ajustes legítimos del SO.
 */
export const recordMonotonicTimestamp = async (
  nowMs: number = Date.now(),
  resetBaseline = false
): Promise<number> => {
  const existing = resetBaseline ? 0 : await readMonotonicTimestamp();
  const next = Math.max(existing, nowMs);
  if (resetBaseline || next > existing) {
    try {
      await secureStorage.setItem(LAST_SEEN_STORAGE_KEY, String(next));
    } catch {
      // No bloquear la operación por un fallo aislado de escritura
    }
  }
  return next;
};

/**
 * Evalúa si la sesión sigue dentro de la ventana offline estricta de 24 horas
 * y verifica que el reloj del sistema no haya sido manipulado (ni hacia atrás ni
 * con `loginTime` forjado en el futuro).
 */
export const evaluateOfflineWindow = async (params: {
  loginTime: unknown;
  sessionLastSeenAt?: unknown;
  nowMs?: number;
}): Promise<OfflineWindowEvaluation> => {
  const nowMs = params.nowMs ?? Date.now();
  const loginTime =
    typeof params.loginTime === "number" &&
    Number.isFinite(params.loginTime) &&
    params.loginTime > 0
      ? params.loginTime
      : null;

  const storedWatermark = await readMonotonicTimestamp();
  const sessionLastSeen =
    typeof params.sessionLastSeenAt === "number" &&
    Number.isFinite(params.sessionLastSeenAt) &&
    params.sessionLastSeenAt > 0
      ? params.sessionLastSeenAt
      : 0;

  if (loginTime === null) {
    return {
      valid: false,
      reason: "missing_login_time",
      lastKnownMs: Math.max(storedWatermark, sessionLastSeen),
    };
  }

  const lastKnownMs = Math.max(storedWatermark, sessionLastSeen, loginTime);

  // Detectar retroceso de reloj del sistema O `loginTime` forjado en el futuro
  if (nowMs + CLOCK_ROLLBACK_TOLERANCE_MS < lastKnownMs) {
    return {
      valid: false,
      reason: "clock_rollback",
      lastKnownMs,
    };
  }

  // Ventana offline estricta de 24 horas desde la última validación online
  if (nowMs - loginTime > MAX_OFFLINE_MS) {
    return {
      valid: false,
      reason: "offline_expired",
      lastKnownMs,
    };
  }

  return {
    valid: true,
    lastKnownMs,
  };
};
