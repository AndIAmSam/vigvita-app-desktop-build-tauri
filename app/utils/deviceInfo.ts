/**
 * Telemetría de dispositivo y almacenamiento secreto de `device_token` por cuenta
 * para VigADN Desktop API v20.
 *
 * Responsabilidades:
 * - Guardar el `device_token` (64 caracteres hexadecimales) emitido por el servidor en
 *   `POST /api/login?api=true` en el mismo almacenamiento donde vive el token de sesión
 *   (`localforage` en Web, `AsyncStorage` en iOS/Android), indexado por cuenta normalizada
 *   para que múltiples usuarios en el mismo equipo no se sobrescriban.
 * - NUNCA generar un `device_token` en el cliente: si la cuenta no tiene uno, se omite.
 * - Tratar `device_token` como secreto: nunca reflejarlo en `window.localStorage`, nunca
 *   exponerlo en UI, logs ni reportes (`POST /api/app-reports`).
 * - Resolver `os` (máx. 50 chars), `app_version` (máx. 32 chars) y `device_name` (máx. 100 chars)
 *   de forma precisa en Web/Desktop, iOS/iPadOS y Android sin dependencias nativas adicionales.
 */

import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import localforage from "localforage";
import Constants from "expo-constants";
import { APP_VERSION } from "../constants/AppInfo";
import { truncateToChars } from "./utf8";
import { secureStorage } from "./secureBridge";

export const DEVICE_TOKENS_STORAGE_KEY = "vigadn_device_tokens";
export const LEGACY_DEVICE_ID_STORAGE_KEY = "vigadn_device_id";
export const MAX_DEVICE_NAME_CHARS = 100;
export const MAX_OS_CHARS = 50;
export const MAX_APP_VERSION_CHARS = 32;

const DEVICE_TOKEN_REGEX = /^[0-9a-f]{64}$/i;
// API Desktop v20: SemVer 2.0 estricto (MAJOR.MINOR.PATCH, -pre y +build opcionales, sin 'v' inicial, <= 32 chars)
const SEMVER_V20_REGEX =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

const ANDROID_API_TO_VERSION: Record<number, string> = {
  36: "16",
  35: "15",
  34: "14",
  33: "13",
  32: "12L",
  31: "12",
  30: "11",
  29: "10",
  28: "9",
  27: "8.1",
  26: "8.0",
  25: "7.1",
  24: "7.0",
  23: "6.0",
  22: "5.1",
  21: "5.0",
};

export interface LoginDevicePayload {
  device_token?: string;
  device_name?: string;
  os?: string;
  app_version?: string;
}

export interface AppReportDeviceMetadata {
  app_version: string;
  os: string;
}

// Cola serializada para evitar condiciones de carrera en read-modify-write del mapa por cuenta
let tokenWriteQueue: Promise<void> = Promise.resolve();

/**
 * Reinicia estado interno en memoria (exclusivamente para pruebas unitarias/integración).
 */
export const _resetDeviceInfoCacheForTests = () => {
  tokenWriteQueue = Promise.resolve();
};

const isWebPlatform = (): boolean =>
  typeof Platform !== "undefined" && Platform?.OS === "web";

/**
 * Normaliza el correo electrónico usado como clave por cuenta.
 */
export const normalizeAccountKey = (email: string): string =>
  typeof email === "string" ? email.trim().toLowerCase() : "";

/**
 * Verifica que un valor sea un `device_token` válido emitido por el servidor
 * (64 caracteres hexadecimales).
 */
export const isValidDeviceToken = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  return DEVICE_TOKEN_REGEX.test(value.trim());
};

const readDeviceTokensMap = async (): Promise<Record<string, string>> => {
  try {
    const raw = await secureStorage.getItem(DEVICE_TOKENS_STORAGE_KEY);

    if (typeof raw !== "string" || !raw.trim()) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }

    const clean: Record<string, string> = Object.create(null);
    for (const [key, value] of Object.entries(parsed)) {
      const normalizedKey = normalizeAccountKey(key);
      if (normalizedKey && isValidDeviceToken(value)) {
        clean[normalizedKey] = value.trim();
      }
    }
    return clean;
  } catch {
    return Object.create(null);
  }
};

const writeDeviceTokensMap = async (map: Record<string, string>): Promise<void> => {
  try {
    const serialized = JSON.stringify(map);
    await secureStorage.setItem(DEVICE_TOKENS_STORAGE_KEY, serialized);
  } catch {
    // Nunca propagar error de escritura para no bloquear el login
  }
};

/**
 * Devuelve el `device_token` previamente emitido por el servidor para `email`,
 * o `undefined` si no existe uno válido para esa cuenta. Nunca genera tokens.
 */
export const getDeviceTokenForUser = async (email: string): Promise<string | undefined> => {
  const accountKey = normalizeAccountKey(email);
  if (!accountKey) return undefined;

  try {
    await tokenWriteQueue;
  } catch {
    // Continuar con lectura limpia
  }

  const map = await readDeviceTokensMap();
  const token = map[accountKey];
  return isValidDeviceToken(token) ? token.trim() : undefined;
};

/**
 * Guarda (o reemplaza) el `device_token` emitido por el servidor para `email`
 * sin alterar los tokens guardados de otras cuentas en esta misma instalación.
 */
export const saveDeviceTokenForUser = async (
  email: string,
  token: unknown
): Promise<void> => {
  const accountKey = normalizeAccountKey(email);
  if (!accountKey || !isValidDeviceToken(token)) return;
  const cleanToken = token.trim();

  const op = tokenWriteQueue.then(async () => {
    const map = await readDeviceTokensMap();
    map[accountKey] = cleanToken;
    await writeDeviceTokensMap(map);
  });

  tokenWriteQueue = op.catch(() => {});
  await tokenWriteQueue;
};

/**
 * Limpieza silenciosa de la clave obsoleta `vigadn_device_id` de API v18 (si existiera).
 */
export const cleanupLegacyDeviceId = async (): Promise<void> => {
  try {
    if (isWebPlatform()) {
      const legacyForage = await localforage.getItem<string>(LEGACY_DEVICE_ID_STORAGE_KEY);
      if (legacyForage !== null && legacyForage !== undefined) {
        await localforage.removeItem(LEGACY_DEVICE_ID_STORAGE_KEY);
      }
      if (typeof window !== "undefined" && window.localStorage) {
        if (window.localStorage.getItem(LEGACY_DEVICE_ID_STORAGE_KEY) !== null) {
          window.localStorage.removeItem(LEGACY_DEVICE_ID_STORAGE_KEY);
        }
      }
    } else {
      const legacyAsync = await AsyncStorage.getItem(LEGACY_DEVICE_ID_STORAGE_KEY);
      if (legacyAsync !== null && legacyAsync !== undefined) {
        await AsyncStorage.removeItem(LEGACY_DEVICE_ID_STORAGE_KEY);
      }
    }
  } catch {
    // Limpieza best-effort; nunca interrumpir el arranque
  }
};

/**
 * Valida que una cadena cumpla el formato de versión exigido por API Desktop v20
 * (`MAJOR.MINOR.PATCH` con pre-release/build opcionales, sin `'v'` inicial y hasta 32 caracteres).
 */
export const isValidSemverVersion = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_APP_VERSION_CHARS && SEMVER_V20_REGEX.test(trimmed);
};

/**
 * Devuelve la versión normalizada de la aplicación (sin `'v'` inicial, máx. 32 caracteres, nunca vacía).
 */
export const getAppVersion = (): string => {
  const withoutLeadingV = String(APP_VERSION || "").trim().replace(/^v(?=\d)/i, "");
  const cleaned = truncateToChars(withoutLeadingV, MAX_APP_VERSION_CHARS);
  return cleaned || "1.3.17";
};

const formatCleanVersion = (raw: string): string => {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  // Normalizar versiones tipo "15.1.0" -> "15.1", conservando "15.1.2"
  return trimmed.replace(/^(\d+\.\d+)\.0+$/, "$1");
};

const detectWebOsFromUserAgent = (ua: string, maxTouchPoints = 0): string => {
  if (!ua) return "Web";

  // iPadOS moderno en Safari puede reportarse como Macintosh + touch
  if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && maxTouchPoints > 1)) {
    const iosMatch = /OS\s+(\d+)[._](\d+)(?:[._](\d+))?/i.exec(ua);
    if (iosMatch) {
      const ver = formatCleanVersion(
        iosMatch[3] ? `${iosMatch[1]}.${iosMatch[2]}.${iosMatch[3]}` : `${iosMatch[1]}.${iosMatch[2]}`
      );
      return `iPadOS ${ver}`;
    }
    return "iPadOS";
  }

  if (/iPhone|iPod/i.test(ua)) {
    const iosMatch = /OS\s+(\d+)[._](\d+)(?:[._](\d+))?/i.exec(ua);
    if (iosMatch) {
      const ver = formatCleanVersion(
        iosMatch[3] ? `${iosMatch[1]}.${iosMatch[2]}.${iosMatch[3]}` : `${iosMatch[1]}.${iosMatch[2]}`
      );
      return `iOS ${ver}`;
    }
    return "iOS";
  }

  const androidMatch = /Android\s+(\d+(?:\.\d+)?)/i.exec(ua);
  if (androidMatch) {
    return `Android ${androidMatch[1]}`;
  }

  const winMatch = /Windows NT\s+(\d+\.\d+)/i.exec(ua);
  if (winMatch) {
    const nt = winMatch[1];
    if (nt === "10.0") return "Windows 10";
    if (nt === "6.3") return "Windows 8.1";
    if (nt === "6.2") return "Windows 8";
    if (nt === "6.1") return "Windows 7";
    return `Windows NT ${nt}`;
  }
  if (/Windows/i.test(ua)) return "Windows";

  const macMatch = /Mac OS X\s+(\d+)[._](\d+)(?:[._](\d+))?/i.exec(ua);
  if (macMatch) {
    const ver = formatCleanVersion(
      macMatch[3] ? `${macMatch[1]}.${macMatch[2]}.${macMatch[3]}` : `${macMatch[1]}.${macMatch[2]}`
    );
    return `macOS ${ver}`;
  }
  if (/Macintosh|Mac OS/i.test(ua)) return "macOS";

  if (/CrOS/i.test(ua)) return "ChromeOS";
  if (/Linux/i.test(ua)) return "Linux";

  return "Web";
};

const detectWebOs = async (): Promise<string> => {
  const nav: any = typeof navigator !== "undefined" ? navigator : undefined;
  if (!nav) return "Web";

  // 1. User-Agent Client Hints (Chromium / Edge / WebView2: distingue Windows 11 de Windows 10)
  try {
    const uaData = nav.userAgentData;
    if (uaData && typeof uaData.getHighEntropyValues === "function") {
      let timerId: ReturnType<typeof setTimeout> | undefined;
      let hints: any = null;
      try {
        hints = await Promise.race([
          uaData.getHighEntropyValues(["platform", "platformVersion"]),
          new Promise<null>((resolve) => {
            timerId = setTimeout(() => resolve(null), 500);
          }),
        ]);
      } finally {
        if (timerId !== undefined) {
          clearTimeout(timerId);
        }
      }

      const platform = typeof hints?.platform === "string" ? hints.platform.trim() : "";
      const platformVersion =
        typeof hints?.platformVersion === "string" ? hints.platformVersion.trim() : "";

      if (platform) {
        if (platform.toLowerCase() === "windows" && platformVersion) {
          const major = parseInt(platformVersion.split(".")[0], 10);
          if (Number.isFinite(major)) {
            if (major >= 13) return "Windows 11";
            if (major >= 1) return "Windows 10";
            return "Windows";
          }
        }

        if (platform.toLowerCase() === "macos" && platformVersion) {
          return `macOS ${formatCleanVersion(platformVersion)}`;
        }

        if (platformVersion) {
          return `${platform} ${formatCleanVersion(platformVersion)}`;
        }
        return platform;
      }
    }
  } catch {
    // Fallback a userAgent estándar
  }

  return detectWebOsFromUserAgent(
    typeof nav.userAgent === "string" ? nav.userAgent : "",
    typeof nav.maxTouchPoints === "number" ? nav.maxTouchPoints : 0
  );
};

/**
 * Resuelve el sistema operativo y versión (ej. "Windows 11", "macOS 15.1", "iPadOS 18.2", "Android 14").
 * Siempre retorna una cadena no vacía de máximo 50 caracteres.
 */
export const getOsInfo = async (): Promise<string> => {
  let rawOs = "";

  try {
    const os = typeof Platform !== "undefined" ? Platform.OS : "web";

    if (os === "ios") {
      const isMacCatalyst = Boolean((Platform as any)?.isMacCatalyst);
      const isPad = Boolean((Platform as any)?.isPad);
      const label = isMacCatalyst ? "macOS" : isPad ? "iPadOS" : "iOS";
      const ver = Platform.Version !== undefined && Platform.Version !== null
        ? String(Platform.Version).trim()
        : "";
      rawOs = ver ? `${label} ${ver}` : label;
    } else if (os === "android") {
      const constants: any = (Platform as any)?.constants;
      const release = typeof constants?.Release === "string" ? constants.Release.trim() : "";
      if (release) {
        rawOs = `Android ${release}`;
      } else {
        const apiLevel = Number(Platform.Version);
        if (Number.isFinite(apiLevel) && ANDROID_API_TO_VERSION[apiLevel]) {
          rawOs = `Android ${ANDROID_API_TO_VERSION[apiLevel]}`;
        } else if (Number.isFinite(apiLevel) && apiLevel > 0) {
          rawOs = `Android (API ${apiLevel})`;
        } else {
          rawOs = "Android";
        }
      }
    } else if (os === "web") {
      rawOs = await detectWebOs();
    } else {
      const ver = Platform.Version ? ` ${String(Platform.Version).trim()}` : "";
      rawOs = `${os}${ver}`.trim();
    }
  } catch {
    rawOs = "";
  }

  const normalized = truncateToChars(rawOs.replace(/\s+/g, " ").trim(), MAX_OS_CHARS);
  return normalized || "Unknown OS";
};

/**
 * Resuelve un nombre reconocible del dispositivo cuando está disponible (máx. 100 caracteres).
 * En iOS/Android usa `expo-constants` + `Platform.constants`. En Web puro devuelve `undefined`
 * para omitir el campo opcional en lugar de enviar datos irrelevantes.
 */
export const getDeviceName = async (): Promise<string | undefined> => {
  try {
    const os = typeof Platform !== "undefined" ? Platform.OS : "web";
    const consts: any = Constants;

    if (os === "ios") {
      const deviceName =
        typeof consts?.deviceName === "string" ? consts.deviceName.trim() : "";
      const iosModel =
        typeof consts?.platform?.ios?.model === "string"
          ? consts.platform.ios.model.trim()
          : typeof consts?.platform?.ios?.platform === "string"
            ? consts.platform.ios.platform.trim()
            : "";

      // Si iOS 16+ devuelve el genérico "iPad"/"iPhone" y tenemos modelo más específico, preferir el modelo
      const isGeneric = deviceName === "iPad" || deviceName === "iPhone";
      const candidate =
        deviceName && (!isGeneric || !iosModel)
          ? deviceName
          : iosModel || deviceName;

      const cleaned = truncateToChars(candidate.replace(/\s+/g, " ").trim(), MAX_DEVICE_NAME_CHARS);
      return cleaned || undefined;
    }

    if (os === "android") {
      const deviceName =
        typeof consts?.deviceName === "string" ? consts.deviceName.trim() : "";
      if (deviceName) {
        return truncateToChars(deviceName.replace(/\s+/g, " ").trim(), MAX_DEVICE_NAME_CHARS);
      }

      const platformConsts: any = (Platform as any)?.constants;
      const brand =
        typeof platformConsts?.Brand === "string"
          ? platformConsts.Brand.trim()
          : typeof platformConsts?.Manufacturer === "string"
            ? platformConsts.Manufacturer.trim()
            : "";
      const model =
        typeof platformConsts?.Model === "string" ? platformConsts.Model.trim() : "";

      let combined = "";
      if (brand && model) {
        combined = model.toLowerCase().startsWith(brand.toLowerCase())
          ? model
          : `${brand} ${model}`;
      } else {
        combined = model || brand;
      }

      const cleaned = truncateToChars(combined.replace(/\s+/g, " ").trim(), MAX_DEVICE_NAME_CHARS);
      return cleaned || undefined;
    }

    return undefined;
  } catch {
    return undefined;
  }
};

/**
 * Construye los campos opcionales de dispositivo permitidos por `POST /api/login?api=true` (API v19).
 * - Incluye `device_token` únicamente si existe uno guardado para `email`; si no, lo omite.
 * - Nunca envía `device_id`, ni valores null/vacíos/no-string (evita 400 y 422).
 */
export const getLoginDevicePayload = async (email?: string): Promise<LoginDevicePayload> => {
  const payload: LoginDevicePayload = {};

  try {
    const [deviceTokenRes, deviceNameRes, osRes] = await Promise.allSettled([
      email ? getDeviceTokenForUser(email) : Promise.resolve(undefined),
      getDeviceName(),
      getOsInfo(),
    ]);

    if (deviceTokenRes.status === "fulfilled" && isValidDeviceToken(deviceTokenRes.value)) {
      payload.device_token = deviceTokenRes.value;
    }

    if (deviceNameRes.status === "fulfilled" && typeof deviceNameRes.value === "string") {
      const name = truncateToChars(deviceNameRes.value.trim(), MAX_DEVICE_NAME_CHARS);
      if (name) {
        payload.device_name = name;
      }
    }

    if (osRes.status === "fulfilled" && typeof osRes.value === "string") {
      const os = truncateToChars(osRes.value.trim(), MAX_OS_CHARS);
      if (os) {
        payload.os = os;
      }
    }

    const appVersion = getAppVersion();
    if (appVersion) {
      payload.app_version = appVersion;
    }
  } catch {
    // Aislar cualquier fallo inesperado; al menos intentar enviar app_version
    const appVersion = getAppVersion();
    if (appVersion) {
      payload.app_version = appVersion;
    }
  }

  return payload;
};

/**
 * Resuelve los metadatos obligatorios para `POST /api/app-reports` (API v19).
 * Garantiza `app_version` (<= 32 chars) y `os` (<= 50 chars) siempre no vacíos.
 * Jamás incluye `device_token` ni ningún identificador secreto.
 */
export const getAppReportDeviceMetadata = async (): Promise<AppReportDeviceMetadata> => {
  const [osRes] = await Promise.allSettled([getOsInfo()]);

  const os =
    osRes.status === "fulfilled" && osRes.value.trim()
      ? truncateToChars(osRes.value.trim(), MAX_OS_CHARS)
      : "Unknown OS";

  return {
    app_version: getAppVersion(),
    os,
  };
};
