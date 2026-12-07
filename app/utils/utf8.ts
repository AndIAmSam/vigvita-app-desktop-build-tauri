/**
 * Utilidades UTF-8, UUID y coerción numérica estricta para API Desktop v18.
 *
 * El servidor mide límites de longitud en BYTES UTF-8 (no caracteres UTF-16) en:
 * - clients[].name: máx. 100 bytes UTF-8
 * - clients[].data.referrals[].notes: máx. 255 bytes UTF-8
 * - POST /api/app-reports -> log: máx. 5 MiB (5,242,880 bytes UTF-8) tras trim()
 * Además, los campos `id`, `advisor_id` y `device_id` siguen formato UUID estándar,
 * y los campos marcados como `integer` en el esquema deben enviarse como enteros JSON estrictos.
 */

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Calcula la longitud exacta en bytes UTF-8 de una cadena, compatible con
 * Web, React Native (Hermes/JSC) y Jest sin depender de TextEncoder global.
 */
export const getUtf8ByteLength = (str: string): number => {
  if (!str) return 0;
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.codePointAt(i);
    if (code === undefined) break;
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code <= 0xffff) {
      bytes += 3;
    } else {
      bytes += 4;
      i++; // Saltar surrogate pair bajo
    }
  }
  return bytes;
};

/**
 * Recorta una cadena para que su representación UTF-8 nunca exceda `maxBytes`,
 * respetando code points Unicode completos (no parte acentos ni emojis/surrogates).
 */
export const truncateToUtf8Bytes = (str: string, maxBytes: number): string => {
  if (!str || maxBytes <= 0) return "";
  if (getUtf8ByteLength(str) <= maxBytes) return str;

  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.codePointAt(i);
    if (code === undefined) break;

    let charBytes: number;
    let charUnits = 1;
    if (code <= 0x7f) {
      charBytes = 1;
    } else if (code <= 0x7ff) {
      charBytes = 2;
    } else if (code <= 0xffff) {
      charBytes = 3;
    } else {
      charBytes = 4;
      charUnits = 2;
    }

    if (bytes + charBytes > maxBytes) {
      return str.slice(0, i);
    }

    bytes += charBytes;
    if (charUnits === 2) {
      i++; // Saltar surrogate pair bajo
    }
  }

  return str;
};

/**
 * Recorta una cadena por el INICIO conservando la parte MÁS RECIENTE (cola/final)
 * para que su representación UTF-8 nunca exceda `maxBytes`, sin partir code points
 * Unicode ni pares subrogados UTF-16.
 *
 * Usado por `POST /api/app-reports` (API v18), donde `log` tiene tope de 5 MiB UTF-8
 * y los logs están ordenados cronológicamente (antiguo -> reciente).
 */
export const truncateTailToUtf8Bytes = (
  str: string,
  maxBytes: number,
  preferLineBoundary = true
): string => {
  if (!str || maxBytes <= 0) return "";
  if (getUtf8ByteLength(str) <= maxBytes) return str;

  let bytes = 0;
  let startIndex = str.length;

  for (let i = str.length - 1; i >= 0; i--) {
    const unit = str.charCodeAt(i);
    let code = unit;
    let charUnits = 1;

    // Si es surrogate bajo precedido por surrogate alto, consumir el par completo
    if (unit >= 0xdc00 && unit <= 0xdfff && i > 0) {
      const prev = str.charCodeAt(i - 1);
      if (prev >= 0xd800 && prev <= 0xdbff) {
        code = ((prev - 0xd800) << 10) + (unit - 0xdc00) + 0x10000;
        charUnits = 2;
      }
    }

    let charBytes: number;
    if (code <= 0x7f) {
      charBytes = 1;
    } else if (code <= 0x7ff) {
      charBytes = 2;
    } else if (code <= 0xffff) {
      charBytes = 3;
    } else {
      charBytes = 4;
    }

    if (bytes + charBytes > maxBytes) {
      break;
    }

    bytes += charBytes;
    startIndex = i - (charUnits - 1);
    if (charUnits === 2) {
      i--; // Saltar surrogate alto ya consumido
    }
  }

  const tail = str.slice(startIndex);
  if (preferLineBoundary && startIndex > 0 && str.charCodeAt(startIndex - 1) !== 10) {
    const firstNewline = tail.indexOf("\n");
    if (firstNewline !== -1 && firstNewline + 1 < tail.length) {
      const aligned = tail.slice(firstNewline + 1);
      if (aligned.trim().length > 0) {
        return aligned;
      }
    }
  }

  return tail;
};

/**
 * Recorta una cadena a un máximo de `maxChars` caracteres Unicode (code points),
 * evitando cortar emojis o pares subrogados a la mitad.
 * Usado en campos v18 medidos en caracteres (`device_name`, `os`, `app_version`, `comment`).
 */
export const truncateToChars = (str: string, maxChars: number): string => {
  if (!str || maxChars <= 0) return "";
  if (str.length <= maxChars) return str;
  const chars = Array.from(str);
  return chars.length <= maxChars ? str : chars.slice(0, maxChars).join("");
};

/**
 * Genera un UUID v4 RFC 4122 válido (`8-4-4-4-12` hex), compatible con
 * Web, Hermes/React Native y Jest.
 */
export const generateUuidV4 = (): string => {
  const cryptoObj: any =
    typeof globalThis !== "undefined" ? (globalThis as any).crypto : undefined;

  if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
    try {
      const generated = String(cryptoObj.randomUUID()).toLowerCase();
      if (isValidUuid(generated)) return generated;
    } catch {
      // Continuar al fallback con getRandomValues / Math.random
    }
  }

  const bytes = new Uint8Array(16);
  if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }

  // RFC 4122 versión 4 y variante 10xx
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10, 16).join("")}`;
};

/**
 * Verifica que un valor sea un string UUID estándar (8-4-4-4-12 hex).
 * Previene respuestas 400 text/plain al decodificar `id` o `advisor_id`.
 */
export const isValidUuid = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  return UUID_REGEX.test(value.trim());
};

/**
 * Convierte de forma segura a entero JSON para campos `type: integer` del esquema v16.
 * Nunca devuelve NaN, Infinity, -0 ni decimales.
 */
export const parseIntSafe = (val: unknown): number => {
  if (val === null || val === undefined || val === "") return 0;
  const num =
    typeof val === "number"
      ? val
      : Number(String(val).replace(/,/g, "").trim());
  if (!Number.isFinite(num)) return 0;
  const rounded = Math.round(num);
  return rounded === 0 ? 0 : rounded;
};

/**
 * Convierte de forma segura a número decimal (hasta 2 decimales) para campos `type: number`.
 */
export const parseFloatSafe = (val: unknown): number => {
  if (val === null || val === undefined || val === "") return 0;
  const num =
    typeof val === "number"
      ? val
      : Number(String(val).replace(/,/g, "").trim());
  if (!Number.isFinite(num)) return 0;
  const rounded = Math.round(num * 100) / 100;
  return rounded === 0 ? 0 : rounded;
};

/**
 * Convierte a string seguro para campos `type: string` del esquema v16.
 */
export const toSafeString = (val: unknown): string => {
  if (val === null || val === undefined) return "";
  return String(val);
};
