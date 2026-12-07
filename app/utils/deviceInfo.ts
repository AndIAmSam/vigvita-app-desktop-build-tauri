/**
 * Telemetría e identidad persistente del dispositivo para VigADN Desktop API v18.
 *
 * Responsabilidades:
 * - Generar y persistir `device_id` (UUID v4) una sola vez por instalación.
 *   NUNCA se elimina al cerrar sesión (`logout`) ni al expirar credenciales.
 * - Resolver `os` (máx. 50 chars), `app_version` (máx. 32 chars) y `device_name` (máx. 100 chars)
 *   de forma precisa en Web/Desktop, iOS/iPadOS y Android sin dependencias nativas adicionales.
 * - Aislar completamente errores de lectura/storage para que el login jamás falle por telemetría.
 */

import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import localforage from "localforage";
import Constants from "expo-constants";
import { APP_VERSION } from "../constants/AppInfo";
import { generateUuidV4, isValidUuid, truncateToChars } from "./utf8";

export const DEVICE_ID_STORAGE_KEY = "vigadn_device_id";
export const MAX_DEVICE_NAME_CHARS = 100;
export const MAX_OS_CHARS = 50;
export const MAX_APP_VERSION_CHARS = 32;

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
  device_id?: string;
  device_name?: string;
  os?: string;
  app_version?: string;
}

export interface AppReportDeviceMetadata {
  app_version: string;
  os: string;
  device_id: string;
}

let cachedDeviceId: string | null = null;
let inFlightDeviceIdPromise: Promise<string> | null = null;

/**
 * Limpia el caché en memoria (exclusivamente para pruebas unitarias/integración).
 */
export const _resetDeviceInfoCacheForTests = () => {
  cachedDeviceId = null;
  inFlightDeviceIdPromise = null;
};

const isWebPlatform = (): boolean =>
  typeof Platform !== "undefined" && Platform?.OS === "web";

const readWebLocalStorage = (key: string): string | null => {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage.getItem(key);
    }
  } catch {
    // Modo privado o sandbox sin localStorage
  }
  return null;
};

const writeWebLocalStorage = (key: string, value: string): void => {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // Ignorar error de cuota o restricciones del navegador
  }
};

const readStoredDeviceId = async (): Promise<string | null> => {
  try {
    if (isWebPlatform()) {
      const fromForage = await localforage.getItem<string>(DEVICE_ID_STORAGE_KEY);
      if (typeof fromForage === "string" && isValidUuid(fromForage)) {
        const normalized = fromForage.trim().toLowerCase();
        writeWebLocalStorage(DEVICE_ID_STORAGE_KEY, normalized);
        return normalized;
      }
      const fromLocalStorage = readWebLocalStorage(DEVICE_ID_STORAGE_KEY);
      if (typeof fromLocalStorage === "string" && isValidUuid(fromLocalStorage)) {
        const normalized = fromLocalStorage.trim().toLowerCase();
        await localforage.setItem(DEVICE_ID_STORAGE_KEY, normalized).catch(() => {});
        return normalized;
      }
      return null;
    }

    const fromAsync = await AsyncStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (typeof fromAsync === "string" && isValidUuid(fromAsync)) {
      return fromAsync.trim().toLowerCase();
    }
    return null;
  } catch {
    return null;
  }
};

const persistDeviceId = async (uuid: string): Promise<void> => {
  try {
    if (isWebPlatform()) {
      writeWebLocalStorage(DEVICE_ID_STORAGE_KEY, uuid);
      await localforage.setItem(DEVICE_ID_STORAGE_KEY, uuid);
    } else {
      await AsyncStorage.setItem(DEVICE_ID_STORAGE_KEY, uuid);
    }
  } catch {
    // No propagar error de escritura para no bloquear el arranque ni el login
  }
};

/**
 * Devuelve el UUID v4 único de esta instalación de la app.
 * Si no existe (o el valor guardado estaba corrupto), lo genera una vez y lo persiste.
 * Deduplica llamadas concurrentes para garantizar un único identificador estable.
 */
export const getOrCreateDeviceId = async (): Promise<string> => {
  if (cachedDeviceId && isValidUuid(cachedDeviceId)) {
    return cachedDeviceId;
  }

  if (inFlightDeviceIdPromise) {
    return inFlightDeviceIdPromise;
  }

  inFlightDeviceIdPromise = (async () => {
    const existing = await readStoredDeviceId();
    if (existing && isValidUuid(existing)) {
      cachedDeviceId = existing;
      return existing;
    }

    const fresh = generateUuidV4();
    cachedDeviceId = fresh;
    await persistDeviceId(fresh);
    return fresh;
  })().finally(() => {
    inFlightDeviceIdPromise = null;
  });

  return inFlightDeviceIdPromise;
};

/**
 * Devuelve la versión normalizada de la aplicación (máx. 32 caracteres, nunca vacía).
 */
export const getAppVersion = (): string => {
  const cleaned = truncateToChars(String(APP_VERSION || "").trim(), MAX_APP_VERSION_CHARS);
  return cleaned || "1.3.15";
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
 * Construye los campos opcionales de dispositivo permitidos por `POST /api/login?api=true` (API v18).
 * Nunca lanza excepciones ni incluye valores null/vacíos/no-string (evita 400 y 422).
 */
export const getLoginDevicePayload = async (): Promise<LoginDevicePayload> => {
  const payload: LoginDevicePayload = {};

  try {
    const [deviceIdRes, deviceNameRes, osRes] = await Promise.allSettled([
      getOrCreateDeviceId(),
      getDeviceName(),
      getOsInfo(),
    ]);

    if (deviceIdRes.status === "fulfilled" && isValidUuid(deviceIdRes.value)) {
      payload.device_id = deviceIdRes.value;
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
 * Resuelve los metadatos obligatorios para `POST /api/app-reports` (API v18).
 * Garantiza `app_version` (<= 32 chars) y `os` (<= 50 chars) siempre no vacíos.
 */
export const getAppReportDeviceMetadata = async (): Promise<AppReportDeviceMetadata> => {
  const [osRes, deviceIdRes] = await Promise.allSettled([
    getOsInfo(),
    getOrCreateDeviceId(),
  ]);

  const os =
    osRes.status === "fulfilled" && osRes.value.trim()
      ? truncateToChars(osRes.value.trim(), MAX_OS_CHARS)
      : "Unknown OS";

  const deviceId =
    deviceIdRes.status === "fulfilled" && isValidUuid(deviceIdRes.value)
      ? deviceIdRes.value
      : "";

  return {
    app_version: getAppVersion(),
    os,
    device_id: deviceId,
  };
};
