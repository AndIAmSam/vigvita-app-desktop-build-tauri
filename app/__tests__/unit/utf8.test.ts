/**
 * Unit Test: UTF-8 Byte Length, Truncation, UUID Validation & Strict Numeric Coercion (API v16)
 */
import {
  getUtf8ByteLength,
  truncateToUtf8Bytes,
  truncateTailToUtf8Bytes,
  truncateToChars,
  generateUuidV4,
  isValidUuid,
  parseIntSafe,
  parseFloatSafe,
  toSafeString,
} from '../../utils/utf8';

describe('UTF-8 & Schema Coercion Utilities (API Desktop v16)', () => {
  describe('getUtf8ByteLength', () => {
    it('cuenta correctamente ASCII (1 byte por carácter)', () => {
      expect(getUtf8ByteLength('')).toBe(0);
      expect(getUtf8ByteLength('Juan Perez')).toBe(10);
      expect(getUtf8ByteLength('a'.repeat(100))).toBe(100);
    });

    it('cuenta correctamente acentos y ñ (2 bytes en UTF-8)', () => {
      // "José María Rodríguez Peña" -> 25 caracteres, 4 acentos/ñ (é, í, í, ñ) = 29 bytes
      const sample = 'José María Rodríguez Peña';
      expect(sample.length).toBe(25);
      expect(getUtf8ByteLength(sample)).toBe(29);
    });

    it('cuenta correctamente símbolos de 3 bytes y emojis de 4 bytes', () => {
      expect(getUtf8ByteLength('€')).toBe(3);
      expect(getUtf8ByteLength('🎉')).toBe(4);
      expect(getUtf8ByteLength('José 🎉')).toBe(5 + 1 + 4); // J(1)o(1)s(1)é(2) space(1) 🎉(4) = 10
    });
  });

  describe('truncateToUtf8Bytes', () => {
    it('no modifica cadenas que ya caben dentro del límite de bytes', () => {
      const name = 'José María Rodríguez Peña';
      expect(truncateToUtf8Bytes(name, 100)).toBe(name);
    });

    it('recorta nombres con acentos a <= 100 bytes UTF-8 sin exceder el tope', () => {
      // 60 letras 'á' = 120 bytes UTF-8 (aunque solo 60 caracteres)
      const accented = 'á'.repeat(60);
      expect(accented.length).toBe(60);
      expect(getUtf8ByteLength(accented)).toBe(120);

      const truncated = truncateToUtf8Bytes(accented, 100);
      expect(getUtf8ByteLength(truncated)).toBe(100);
      expect(truncated.length).toBe(50);
    });

    it('recorta notas de referidos con acentos a <= 255 bytes UTF-8', () => {
      // 150 letras 'ñ' = 300 bytes UTF-8
      const note = 'ñ'.repeat(150);
      const truncated = truncateToUtf8Bytes(note, 255);
      // 127 * 2 = 254 bytes (no cabe el 128 porque serían 256)
      expect(getUtf8ByteLength(truncated)).toBe(254);
      expect(truncated.length).toBe(127);
    });

    it('no parte emojis (surrogate pairs) en la frontera del límite', () => {
      // 98 bytes ASCII + emoji de 4 bytes = 102 bytes -> debe quedar solo los 98 bytes ASCII
      const str = 'a'.repeat(98) + '🚀';
      const truncated = truncateToUtf8Bytes(str, 100);
      expect(truncated).toBe('a'.repeat(98));
      expect(getUtf8ByteLength(truncated)).toBe(98);
    });

    it('maneja límites <= 0 y cadenas vacías', () => {
      expect(truncateToUtf8Bytes('Hola', 0)).toBe('');
      expect(truncateToUtf8Bytes('Hola', -5)).toBe('');
      expect(truncateToUtf8Bytes('', 100)).toBe('');
    });
  });

  describe('truncateTailToUtf8Bytes (API v18 — parte más reciente)', () => {
    it('no modifica cadenas que ya caben en maxBytes', () => {
      const log = 'Linea 1\nLinea 2\nLinea 3';
      expect(truncateTailToUtf8Bytes(log, 100)).toBe(log);
    });

    it('conserva la parte más reciente (cola) alineada a salto de línea', () => {
      const log = 'ANTIGUA-0001\nMEDIA-0002\nRECIENTE-0003';
      const tail = truncateTailToUtf8Bytes(log, 25, true);
      expect(tail).toContain('RECIENTE-0003');
      expect(tail).not.toContain('ANTIGUA-0001');
      expect(getUtf8ByteLength(tail)).toBeLessThanOrEqual(25);
    });

    it('no parte caracteres multibyte ni emojis (surrogate pairs) al recortar por el inicio', () => {
      const log = '🚀🎉ñáéíóú_evento_reciente';
      const tail = truncateTailToUtf8Bytes(log, 20, false);
      expect(tail).toContain('evento_reciente');
      expect(tail).not.toContain('\uFFFD');
      expect(getUtf8ByteLength(tail)).toBeLessThanOrEqual(20);
    });

    it('conserva contenido aunque sea una sola línea sin saltos', () => {
      const singleLine = 'A'.repeat(50) + 'FINAL';
      const tail = truncateTailToUtf8Bytes(singleLine, 10, true);
      expect(tail).toBe('AAAAA' + 'FINAL');
      expect(getUtf8ByteLength(tail)).toBe(10);
    });

    it('maneja límites <= 0 y cadenas vacías', () => {
      expect(truncateTailToUtf8Bytes('abc', 0)).toBe('');
      expect(truncateTailToUtf8Bytes('abc', -10)).toBe('');
      expect(truncateTailToUtf8Bytes('', 50)).toBe('');
    });
  });

  describe('truncateToChars y generateUuidV4 (API v18)', () => {
    it('truncateToChars respeta caracteres Unicode completos sin romper emojis', () => {
      expect(truncateToChars('Windows 11', 50)).toBe('Windows 11');
      expect(truncateToChars('a'.repeat(120), 100)).toHaveLength(100);
      expect(truncateToChars('Hola 🚀🎉', 6)).toBe('Hola 🚀');
      expect(truncateToChars('abc', 0)).toBe('');
    });

    it('generateUuidV4 genera UUIDs v4 RFC 4122 válidos y únicos', () => {
      const u1 = generateUuidV4();
      const u2 = generateUuidV4();
      expect(isValidUuid(u1)).toBe(true);
      expect(isValidUuid(u2)).toBe(true);
      expect(u1).not.toBe(u2);
      expect(u1).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    });
  });

  describe('isValidUuid', () => {
    it('acepta UUIDs válidos en minúsculas y mayúsculas', () => {
      expect(isValidUuid('123e4567-e89b-12d3-a456-426614174000')).toBe(true);
      expect(isValidUuid('123E4567-E89B-12D3-A456-426614174000')).toBe(true);
      expect(isValidUuid('  550e8400-e29b-41d4-a716-446655440000  ')).toBe(true);
    });

    it('rechaza cadenas no-UUID y otros tipos', () => {
      expect(isValidUuid('local-1')).toBe(false);
      expect(isValidUuid('srv-123')).toBe(false);
      expect(isValidUuid('')).toBe(false);
      expect(isValidUuid('123e4567-e89b-12d3-a456-42661417400')).toBe(false); // muy corto
      expect(isValidUuid('zzzzzzzz-e89b-12d3-a456-426614174000')).toBe(false); // hex inválido
      expect(isValidUuid(12345)).toBe(false);
      expect(isValidUuid(null)).toBe(false);
      expect(isValidUuid(undefined)).toBe(false);
    });
  });

  describe('parseIntSafe, parseFloatSafe y toSafeString', () => {
    it('parseIntSafe garantiza enteros JSON estrictos', () => {
      expect(parseIntSafe('35')).toBe(35);
      expect(parseIntSafe('34.7')).toBe(35);
      expect(parseIntSafe(12.2)).toBe(12);
      expect(parseIntSafe('1,200')).toBe(1200);
      expect(parseIntSafe('')).toBe(0);
      expect(parseIntSafe(null)).toBe(0);
      expect(parseIntSafe('abc')).toBe(0);
      expect(parseIntSafe(Infinity)).toBe(0);
      expect(Object.is(parseIntSafe(-0), 0)).toBe(true);
      expect(Number.isInteger(parseIntSafe('42.9'))).toBe(true);
    });

    it('parseFloatSafe redondea a 2 decimales y evita NaN/Infinity', () => {
      expect(parseFloatSafe('785062.976')).toBe(785062.98);
      expect(parseFloatSafe('50,000.5')).toBe(50000.5);
      expect(parseFloatSafe('')).toBe(0);
      expect(parseFloatSafe(NaN)).toBe(0);
      expect(parseFloatSafe(Infinity)).toBe(0);
    });

    it('toSafeString convierte cualquier valor a string sin null/undefined', () => {
      expect(toSafeString('hola')).toBe('hola');
      expect(toSafeString(123)).toBe('123');
      expect(toSafeString(null)).toBe('');
      expect(toSafeString(undefined)).toBe('');
    });
  });
});
