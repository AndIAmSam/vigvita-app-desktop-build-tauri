/**
 * Servicio de construcción y envío de reportes técnicos para `POST /api/app-reports`
 * (VigADN Desktop API v20).
 *
 * Garantías de cumplimiento estricto v19:
 * - Allowlist exacto de propiedades JSON (`app_version`, `os`, `log` y opcionalmente `comment`).
 *   Jamás envía campos desconocidos (evita `400 Bad Request`).
 * - `app_version` obligatorio <= 32 chars, `os` obligatorio <= 50 chars, `comment` opcional <= 2000 chars.
 * - `log` obligatorio, sanitizado (sin tokens/contraseñas/`device_token`), no vacío tras `trim()` y <= 5 MiB
 *   (`5,242,880` bytes UTF-8), conservando siempre la parte MÁS RECIENTE (cola/tail).
 * - El cuerpo JSON serializado completo (incluyendo escapes `\n`, `\"`, `\\`, `\uXXXX`) se valida
 *   para mantenerse estrictamente <= 10 MiB (`10,485,760` bytes) evitando `413`.
 * - Timeout de subida de 65s (> límite de 1 min del servidor) y envío como string plano con
 *   `Content-Length` automático.
 * - Clasificación completa de `201`, `409` (`app_report_hourly_limit`, `app_report_in_progress`),
 *   `413`, `422` (ambos formatos), `400`, `404`, `429`, `500` y cierres abruptos de conexión.
 */

import { Platform } from "react-native";
import { APP_VERSION } from "../constants/AppInfo";
import {
  apiFetch,
  safeReadResponseBody,
  parse422Error,
  APP_REPORT_MAX_APP_VERSION_CHARS,
  APP_REPORT_MAX_OS_CHARS,
  APP_REPORT_MAX_COMMENT_CHARS,
  APP_REPORT_MAX_LOG_BYTES,
  APP_REPORT_SAFE_BODY_BYTES,
  APP_REPORT_TIMEOUT_MS,
} from "./apiClient";
import {
  getUtf8ByteLength,
  truncateTailToUtf8Bytes,
  truncateToChars,
} from "./utf8";
import { sanitizeDiagnosticText } from "./logger";

export interface AppReportDiagnosticContext {
  isOnline?: boolean;
  syncStatus?: string;
  pendingClientsCount?: number;
  training?: boolean;
  isLeader?: boolean;
  isAdmin?: boolean;
  timestamp?: string;
}

export interface BuildAppReportParams {
  appVersion: string;
  os: string;
  comment?: string;
  rawLogs?: string;
  diagnosticContext?: AppReportDiagnosticContext;
  /** Permite sobrescribir límites en pruebas unitarias sin asignar buffers de 10 MiB */
  maxLogBytes?: number;
  maxBodyBytes?: number;
}

export interface AppReportPayload {
  app_version: string;
  os: string;
  comment?: string;
  log: string;
}

export interface BuiltAppReport {
  payload: AppReportPayload;
  bodyString: string;
  logBytes: number;
  bodyBytes: number;
  wasTruncated: boolean;
}

export type AppReportErrorCode =
  | "hourly_limit"
  | "in_progress"
  | "payload_too_large"
  | "validation_error"
  | "bad_request"
  | "auth_or_role_denied"
  | "session_expired"
  | "role_not_allowed"
  | "offline"
  | "rate_limited"
  | "server_error"
  | "network_error";

export interface AppReportResult {
  ok: boolean;
  code?: AppReportErrorCode;
  status?: number;
  userMessage: string;
  fieldErrors?: Record<string, string>;
}

const TRUNCATION_BANNER = "[... registros anteriores omitidos por límite de tamaño ...]";

const safeSanitize = (text: string): string => {
  if (!text) return "";
  if (typeof sanitizeDiagnosticText === "function") {
    return sanitizeDiagnosticText(text);
  }
  return text
    .replace(/Bearer\s+(?!\[REDACTED\])[^\s"',}\\`]+/gi, "Bearer [REDACTED]")
    .replace(/"password"\s*:\s*"[^"]*"/gi, '"password":"[REDACTED]"')
    .replace(/\\"password\\"\s*:\s*\\"[^"\\]*\\"/gi, '\\"password\\":\\"[REDACTED]\\"')
    .replace(/"token"\s*:\s*"[^"]*"/gi, '"token":"[REDACTED]"')
    .replace(/\\"token\\"\s*:\s*\\"[^"\\]*\\"/gi, '\\"token\\":\\"[REDACTED]\\"')
    .replace(/"device_token"\s*:\s*"[^"]*"/gi, '"device_token":"[REDACTED]"')
    .replace(/\\"device_token\\"\s*:\s*\\"[^"\\]*\\"/gi, '\\"device_token\\":\\"[REDACTED]\\"')
    .replace(/"offline_lease"\s*:\s*"[^"]*"/gi, '"offline_lease":"[REDACTED]"')
    .replace(/\\"offline_lease\\"\s*:\s*\\"[^"\\]*\\"/gi, '\\"offline_lease\\":\\"[REDACTED]\\"');
};

const buildDiagnosticHeader = (
  appVersion: string,
  os: string,
  ctx?: AppReportDiagnosticContext
): string => {
  const platformName = typeof Platform !== "undefined" ? Platform.OS : "unknown";
  const lines = [
    "=== VigADN Diagnostic Report ===",
    `Timestamp: ${ctx?.timestamp || new Date().toISOString()}`,
    `App Version: ${appVersion}`,
    `OS: ${os}`,
    `Platform: ${platformName}`,
  ];

  if (ctx) {
    if (typeof ctx.isOnline === "boolean") lines.push(`Online: ${ctx.isOnline}`);
    if (ctx.syncStatus) lines.push(`Sync Status: ${ctx.syncStatus}`);
    if (typeof ctx.pendingClientsCount === "number") {
      lines.push(`Pending Local Clients: ${ctx.pendingClientsCount}`);
    }
    lines.push(
      `Role Flags: training=${Boolean(ctx.training)}, leader=${Boolean(ctx.isLeader)}, admin=${Boolean(ctx.isAdmin)}`
    );
  }

  lines.push("=== Logs ===");
  return lines.join("\n");
};

const fitLogToByteBudget = (
  header: string,
  sanitizedLogBody: string,
  maxLogBytes: number
): { text: string; truncated: boolean } => {
  const full = `${header}\n${sanitizedLogBody}`.trim();
  if (getUtf8ByteLength(full) <= maxLogBytes) {
    return { text: full, truncated: false };
  }

  const headerWithBanner = `${header}\n${TRUNCATION_BANNER}\n`;
  const headerPrefixBytes = getUtf8ByteLength(headerWithBanner);

  if (headerPrefixBytes < maxLogBytes) {
    const remainingBytes = maxLogBytes - headerPrefixBytes;
    const tail = truncateTailToUtf8Bytes(sanitizedLogBody, remainingBytes, true).trim();
    if (tail) {
      const combined = `${headerWithBanner}${tail}`.trim();
      if (getUtf8ByteLength(combined) <= maxLogBytes) {
        return { text: combined, truncated: true };
      }
    }
  }

  // Fallback extremo (p. ej. presupuesto muy reducido): conservar estrictamente la cola
  const pureTail = truncateTailToUtf8Bytes(full, maxLogBytes, false).trim();
  if (pureTail) {
    return { text: pureTail, truncated: true };
  }

  // Garantizar siempre texto no vacío
  const minimalHeader = truncateTailToUtf8Bytes(header, maxLogBytes, false).trim();
  return { text: minimalHeader || "VigADN Report", truncated: true };
};

/**
 * Construye y valida el payload JSON para `POST /api/app-reports` cumpliendo ambos límites:
 * 1) `log` <= 5 MiB en bytes UTF-8 tras `trim()` (conservando lo más reciente)
 * 2) Body JSON serializado <= 10 MiB en bytes UTF-8 (considerando escapes JSON `\n`, `\"`, `\uXXXX`)
 */
export const buildAppReportPayload = (params: BuildAppReportParams): BuiltAppReport => {
  const maxLogBytes = Math.min(
    params.maxLogBytes ?? APP_REPORT_MAX_LOG_BYTES,
    APP_REPORT_MAX_LOG_BYTES
  );
  const maxBodyBytes = Math.min(
    params.maxBodyBytes ?? APP_REPORT_SAFE_BODY_BYTES,
    APP_REPORT_SAFE_BODY_BYTES
  );

  const appVersion =
    truncateToChars(String(params.appVersion || "").trim(), APP_REPORT_MAX_APP_VERSION_CHARS) ||
    APP_VERSION;
  const os =
    truncateToChars(String(params.os || "").trim(), APP_REPORT_MAX_OS_CHARS) || "Unknown OS";
  const comment = truncateToChars(
    String(params.comment || "").trim(),
    APP_REPORT_MAX_COMMENT_CHARS
  );

  const header = buildDiagnosticHeader(appVersion, os, params.diagnosticContext);
  const sanitizedRaw = safeSanitize(String(params.rawLogs || "")).trim();
  const logBody = sanitizedRaw || "(Sin eventos registrados aún)";

  // 1. Ajustar `log` al tope de 5 MiB UTF-8
  let currentBudget = maxLogBytes;
  let fitted = fitLogToByteBudget(header, logBody, currentBudget);
  let wasTruncated = fitted.truncated;

  const makePayload = (logText: string): AppReportPayload => {
    const base: AppReportPayload = {
      app_version: appVersion,
      os,
      log: logText,
    };
    if (comment.length > 0) {
      base.comment = comment;
    }
    return base;
  };

  let payload = makePayload(fitted.text);
  let bodyString = JSON.stringify(payload);
  let bodyBytes = getUtf8ByteLength(bodyString);

  // 2. Ajustar si los escapes JSON (\n, \", \uXXXX) empujaron el body por encima de 10 MiB
  let guardIterations = 0;
  while (bodyBytes > maxBodyBytes && guardIterations < 12) {
    guardIterations++;
    wasTruncated = true;

    const currentLogBytes = getUtf8ByteLength(payload.log);
    const ratio = maxBodyBytes / bodyBytes;
    const shrunkBudget = Math.max(
      1,
      Math.min(currentLogBytes - 1, Math.floor(currentLogBytes * ratio * 0.9))
    );

    if (shrunkBudget >= currentBudget && currentBudget > 1) {
      currentBudget = Math.floor(currentBudget * 0.75);
    } else {
      currentBudget = shrunkBudget;
    }

    const refitted = fitLogToByteBudget(header, logBody, currentBudget);
    payload = makePayload(refitted.text);
    bodyString = JSON.stringify(payload);
    bodyBytes = getUtf8ByteLength(bodyString);

    if (currentBudget <= 1) break;
  }

  return {
    payload,
    bodyString,
    logBytes: getUtf8ByteLength(payload.log),
    bodyBytes,
    wasTruncated,
  };
};

/**
 * Envía el body JSON ya construido a `POST /api/app-reports` y mapea todas las respuestas
 * documentadas en VigADN Desktop API v19.
 */
export const sendAppReportRequest = async (
  token: string,
  bodyString: string
): Promise<AppReportResult> => {
  try {
    const response = await apiFetch(
      "/api/app-reports",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: bodyString,
      },
      {
        timeoutMs: APP_REPORT_TIMEOUT_MS,
        maxRetries: 2,
      }
    );

    if (response.status === 201) {
      return {
        ok: true,
        status: 201,
        userMessage: "Tu reporte técnico se envió correctamente al equipo de soporte.",
      };
    }

    const { text, json } = await safeReadResponseBody(response);

    if (response.status === 409) {
      const errorCode = typeof json?.error === "string" ? json.error : "";
      if (errorCode === "app_report_hourly_limit") {
        return {
          ok: false,
          code: "hourly_limit",
          status: 409,
          userMessage:
            "Has alcanzado el límite de 10 reportes por hora. Espera un momento antes de enviar otro.",
        };
      }
      if (errorCode === "app_report_in_progress") {
        return {
          ok: false,
          code: "in_progress",
          status: 409,
          userMessage:
            "Ya hay un reporte tuyo enviándose en este momento (o uno anterior se interrumpió). Espera aproximadamente 1 minuto e intenta de nuevo.",
        };
      }
      return {
        ok: false,
        code: "in_progress",
        status: 409,
        userMessage:
          "No se pudo enviar el reporte en este momento. Espera un minuto e intenta nuevamente.",
      };
    }

    if (response.status === 413) {
      return {
        ok: false,
        code: "payload_too_large",
        status: 413,
        userMessage:
          "El tamaño del reporte excede el límite máximo permitido por el servidor (10 MiB).",
      };
    }

    if (response.status === 422) {
      const parsed = parse422Error(text, json);
      return {
        ok: false,
        code: "validation_error",
        status: 422,
        userMessage: parsed.userMessage,
        fieldErrors: parsed.fields,
      };
    }

    if (response.status === 404 || response.status === 401) {
      return {
        ok: false,
        code: "auth_or_role_denied",
        status: response.status,
        userMessage:
          "El servidor rechazó el envío del reporte (sesión expirada o rol sin permisos).",
      };
    }

    if (response.status === 400) {
      return {
        ok: false,
        code: "bad_request",
        status: 400,
        userMessage:
          "No se pudo procesar el reporte o se superó el tiempo máximo de carga (1 minuto). Espera un minuto e intenta nuevamente.",
      };
    }

    if (response.status === 429) {
      return {
        ok: false,
        code: "rate_limited",
        status: 429,
        userMessage:
          "Demasiadas solicitudes al servidor. Espera unos segundos e intenta de nuevo.",
      };
    }

    if (response.status >= 500) {
      return {
        ok: false,
        code: "server_error",
        status: response.status,
        userMessage:
          "Ocurrió un error interno en el servidor al guardar el reporte. Intenta de nuevo más tarde.",
      };
    }

    return {
      ok: false,
      code: "server_error",
      status: response.status,
      userMessage: `No se pudo enviar el reporte (código ${response.status}). Intenta de nuevo.`,
    };
  } catch {
    // Incluye caídas de red, AbortError por timeout o cierre temprano de conexión
    // del servidor al rechazar 409/413 sin leer el body.
    return {
      ok: false,
      code: "network_error",
      userMessage:
        "No se pudo completar el envío del reporte (conexión interrumpida o tiempo de espera agotado). Verifica tu conexión y espera aproximadamente 1 minuto antes de reintentar.",
    };
  }
};
