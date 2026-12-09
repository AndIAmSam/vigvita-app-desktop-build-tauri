/**
 * Gestión local de aceptación del Aviso de Privacidad y Términos y Condiciones,
 * y apertura garantizada de enlaces oficiales en el navegador externo del sistema
 * para VigADN (Escritorio Tauri/Web y Tablets iOS/Android).
 */

import { Linking, Platform } from "react-native";
import { LEGAL_CONSENT_VERSION } from "../constants/AppInfo";
import {
  appStorage,
  getAccountStorageHash,
  invokeTauriCommand,
  isTauriRuntime,
} from "./secureBridge";

export const LEGAL_CONSENT_STORAGE_KEY = "vigadn_legal_consent_v1";

export const LEGAL_CONSENT_REQUIRED_ERROR =
  "Debes leer y aceptar el Aviso de Privacidad y los Términos y Condiciones para iniciar sesión.";

export interface LegalConsentRecord {
  version: string;
  acceptedAt: string;
}

export type LegalConsentMap = Record<string, LegalConsentRecord>;

let consentWriteQueue: Promise<void> = Promise.resolve();

/**
 * Reinicia la cola de escritura interna (exclusivamente para pruebas).
 */
export const _resetLegalConsentQueueForTests = () => {
  consentWriteQueue = Promise.resolve();
};

const isWebPlatform = (): boolean =>
  typeof Platform !== "undefined" && Platform?.OS === "web";

/**
 * Lee el mapa de aceptaciones legales almacenado localmente en el dispositivo.
 * Indexado por hash determinístico del correo normalizado (`getAccountStorageHash`).
 */
export const readLegalConsentMap = async (): Promise<LegalConsentMap> => {
  try {
    const raw = await appStorage.getItem<string>(LEGAL_CONSENT_STORAGE_KEY);
    if (typeof raw !== "string" || !raw.trim()) return Object.create(null);

    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return Object.create(null);
    }

    const clean: LegalConsentMap = Object.create(null);
    for (const [key, value] of Object.entries(parsed)) {
      if (!key || !value || typeof value !== "object" || Array.isArray(value)) {
        continue;
      }
      const rec = value as Record<string, unknown>;
      if (typeof rec.version === "string" && rec.version.trim()) {
        clean[key] = {
          version: rec.version.trim(),
          acceptedAt: typeof rec.acceptedAt === "string" ? rec.acceptedAt : "",
        };
      }
    }
    return clean;
  } catch {
    return Object.create(null);
  }
};

/**
 * Evalúa de forma síncrona contra un mapa ya cargado si `email` aceptó `version`.
 */
export const isLegalConsentAcceptedInMap = (
  map: LegalConsentMap,
  email: string,
  version: string = LEGAL_CONSENT_VERSION
): boolean => {
  const hash = getAccountStorageHash(email);
  if (!hash || !version) return false;
  const record = map[hash];
  return Boolean(record && record.version === version);
};

/**
 * Verifica en almacenamiento local si `email` ya aceptó `version` en este dispositivo.
 */
export const hasAcceptedLegalConsent = async (
  email: string,
  version: string = LEGAL_CONSENT_VERSION
): Promise<boolean> => {
  const hash = getAccountStorageHash(email);
  if (!hash || !version) return false;

  try {
    await consentWriteQueue;
  } catch {
    // Continuar con lectura limpia
  }

  const map = await readLegalConsentMap();
  return isLegalConsentAcceptedInMap(map, email, version);
};

/**
 * Guarda localmente que `email` aceptó la versión legal vigente en este dispositivo,
 * sin alterar los registros de otras cuentas.
 */
export const saveLegalConsentForUser = async (
  email: string,
  version: string = LEGAL_CONSENT_VERSION
): Promise<void> => {
  const hash = getAccountStorageHash(email);
  if (!hash || !version) return;

  const op = consentWriteQueue.then(async () => {
    try {
      const map = await readLegalConsentMap();
      map[hash] = {
        version,
        acceptedAt: new Date().toISOString(),
      };
      await appStorage.setItem(LEGAL_CONSENT_STORAGE_KEY, JSON.stringify(map));
    } catch {
      // Nunca interrumpir el inicio de sesión por un fallo aislado de almacenamiento
    }
  });

  consentWriteQueue = op.catch(() => {});
  await consentWriteQueue;
};

/**
 * Abre una URL oficial siempre en el navegador externo del sistema:
 * - En Escritorio (Tauri): intenta primero los plugins nativos `opener`/`shell` de Tauri
 *   para garantizar la apertura en el navegador del sistema y cae a `Linking.openURL` si no existen.
 * - En Tablets (iOS/Android) y Web: invoca directamente `Linking.openURL` (sin navegador embebido).
 */
export const openExternalUrl = async (url: string): Promise<void> => {
  if (typeof url !== "string") return;
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return;

  if (isWebPlatform() && isTauriRuntime()) {
    const win = typeof window !== "undefined" ? (window as any) : null;

    if (typeof win?.__TAURI__?.opener?.openUrl === "function") {
      try {
        await win.__TAURI__.opener.openUrl(trimmed);
        return;
      } catch {
        // Continuar con siguiente mecanismo
      }
    }

    const openerRes = await invokeTauriCommand("plugin:opener|open_url", {
      url: trimmed,
    });
    if (openerRes.handled) return;

    if (typeof win?.__TAURI__?.shell?.open === "function") {
      try {
        await win.__TAURI__.shell.open(trimmed);
        return;
      } catch {
        // Continuar con siguiente mecanismo
      }
    }

    const shellRes = await invokeTauriCommand("plugin:shell|open", {
      path: trimmed,
    });
    if (shellRes.handled) return;
  }

  try {
    await Linking.openURL(trimmed);
  } catch {
    // Evitar rechazos no manejados si el sistema no puede abrir la URL
  }
};
