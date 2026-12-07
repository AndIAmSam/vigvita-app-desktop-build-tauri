/**
 * Unit Test: App Reports Service (VigADN Desktop API v19 — POST /api/app-reports)
 */
import {
  buildAppReportPayload,
  sendAppReportRequest,
} from '../../utils/appReports';
import { getUtf8ByteLength } from '../../utils/utf8';
import {
  APP_REPORT_MAX_APP_VERSION_CHARS,
  APP_REPORT_MAX_COMMENT_CHARS,
  APP_REPORT_MAX_OS_CHARS,
} from '../../utils/apiClient';

describe('App Reports Service (API Desktop v19)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  describe('buildAppReportPayload', () => {
    it('incluye únicamente los campos documentados en el allowlist y omite comment si está vacío', () => {
      const built = buildAppReportPayload({
        appVersion: '1.3.16',
        os: 'macOS 15.1',
        comment: '   ',
        rawLogs: '[INFO] App iniciada',
        diagnosticContext: {
          isOnline: true,
          syncStatus: 'synced',
          pendingClientsCount: 0,
          training: false,
          isLeader: false,
          isAdmin: false,
        },
      });

      const parsed = JSON.parse(built.bodyString);
      expect(Object.keys(parsed).sort()).toEqual(['app_version', 'log', 'os']);
      expect(parsed.app_version).toBe('1.3.16');
      expect(parsed.os).toBe('macOS 15.1');
      expect(parsed.log).toContain('App iniciada');
      expect(parsed.log).toContain('=== VigADN Diagnostic Report ===');
      expect(parsed.log).not.toContain('Device ID');
      expect(parsed.log).not.toContain('device_token');
      expect(built.wasTruncated).toBe(false);
    });

    it('incluye comment recortado a máximo 2000 caracteres y recorta app_version (32) y os (50)', () => {
      const built = buildAppReportPayload({
        appVersion: 'v' + '1'.repeat(60),
        os: 'Windows ' + 'X'.repeat(80),
        comment: 'Descripción del error '.repeat(200),
        rawLogs: 'Evento normal',
      });

      expect(built.payload.app_version.length).toBe(APP_REPORT_MAX_APP_VERSION_CHARS);
      expect(built.payload.os.length).toBe(APP_REPORT_MAX_OS_CHARS);
      expect(Array.from(built.payload.comment || '').length).toBe(APP_REPORT_MAX_COMMENT_CHARS);
    });

    it('garantiza log no vacío incluso si no hay logs registrados aún', () => {
      const built = buildAppReportPayload({
        appVersion: '1.3.14',
        os: 'Windows 11',
        rawLogs: '   \n\t  ',
      });

      expect(built.payload.log.trim().length).toBeGreaterThan(0);
      expect(built.payload.log).toContain('(Sin eventos registrados aún)');
    });

    it('redacta tokens Bearer, password, token y device_token del log antes de construir el reporte', () => {
      const secretDevTok = 'f'.repeat(64);
      const built = buildAppReportPayload({
        appVersion: '1.3.16',
        os: 'Windows 11',
        rawLogs: `Req Authorization: Bearer super-secret-opaque-token {"password":"abc","token":"xyz","device_token":"${secretDevTok}"}`,
      });

      expect(built.payload.log).not.toContain('super-secret-opaque-token');
      expect(built.payload.log).not.toContain('"password":"abc"');
      expect(built.payload.log).not.toContain('"token":"xyz"');
      expect(built.payload.log).not.toContain(secretDevTok);
      expect(built.payload.log).toContain('Bearer [REDACTED]');
      expect(built.payload.log).toContain('"device_token":"[REDACTED]"');
    });

    it('recorta por cola conservando los eventos MÁS RECIENTES cuando excede maxLogBytes (UTF-8)', () => {
      const oldLines = Array.from({ length: 40 }, (_, i) => `[INFO] Evento antiguo #${i} ñáéíóú`).join('\n');
      const recentLine = '[ERROR] Evento crítico más reciente 2026';
      const built = buildAppReportPayload({
        appVersion: '1.3.14',
        os: 'Windows 11',
        rawLogs: `${oldLines}\n${recentLine}`,
        maxLogBytes: 600,
        maxBodyBytes: 2000,
      });

      expect(built.wasTruncated).toBe(true);
      expect(built.logBytes).toBeLessThanOrEqual(600);
      expect(getUtf8ByteLength(built.payload.log.trim())).toBeLessThanOrEqual(600);
      expect(built.payload.log).toContain(recentLine);
      expect(built.payload.log).not.toContain('Evento antiguo #0');
    });

    it('respeta también el tope del body JSON serializado cuando hay escapes \\uXXXX intensivos', () => {
      // Cada \u0000 ocupa 1 byte en UTF-8 pero 6 bytes al serializarse como JSON ("\\u0000")
      const heavyEscapedLog = '\u0000'.repeat(400) + '\n[ERROR] Final visible';
      const built = buildAppReportPayload({
        appVersion: '1.3.14',
        os: 'macOS 15.1',
        rawLogs: heavyEscapedLog,
        maxLogBytes: 1000,
        maxBodyBytes: 800,
      });

      expect(built.wasTruncated).toBe(true);
      expect(built.bodyBytes).toBeLessThanOrEqual(800);
      expect(getUtf8ByteLength(built.bodyString)).toBeLessThanOrEqual(800);
      expect(built.payload.log).toContain('[ERROR] Final visible');
    });

    it('converge dentro del límite JSON cuando hay texto ASCII antiguo seguido de caracteres escapados recientes', () => {
      const mixedLog = 'A'.repeat(400) + '\n' + '\u0000'.repeat(250) + '\n[ERROR] Ultimo evento';
      const built = buildAppReportPayload({
        appVersion: '1.3.14',
        os: 'Windows 11',
        rawLogs: mixedLog,
        maxLogBytes: 900,
        maxBodyBytes: 850,
      });

      expect(built.wasTruncated).toBe(true);
      expect(built.logBytes).toBeLessThanOrEqual(900);
      expect(built.bodyBytes).toBeLessThanOrEqual(850);
      expect(built.payload.log).toBe(built.payload.log.trim());
      expect(built.payload.log).toContain('[ERROR] Ultimo evento');
    });
  });

  describe('sendAppReportRequest — matriz completa de respuestas v18', () => {
    const sampleBody = JSON.stringify({
      app_version: '1.3.14',
      os: 'Windows 11',
      comment: 'Falló al guardar',
      log: '[ERROR] Algo falló',
    });

    it('201 Created retorna ok=true y envía headers exactos', async () => {
      global.fetch = jest.fn(async () => ({
        ok: true,
        status: 201,
        headers: new Map([['content-type', 'application/json']]),
        text: async () => JSON.stringify({ status: 'success' }),
      })) as jest.Mock;

      const res = await sendAppReportRequest('tok-abc', sampleBody);
      expect(res.ok).toBe(true);
      expect(res.status).toBe(201);

      expect(global.fetch).toHaveBeenCalledTimes(1);
      const [calledUrl, init] = (global.fetch as jest.Mock).mock.calls[0];
      expect(calledUrl).toContain('/api/app-reports');
      expect(init.method).toBe('POST');
      expect(init.headers['Content-Type']).toBe('application/json');
      expect(init.headers.Authorization).toBe('Bearer tok-abc');
      expect(init.body).toBe(sampleBody);
      // Verifica que se adjuntó AbortSignal para el timeout de 65s
      expect(init.signal).toBeDefined();
    });

    it('configura el timeout de subida en 65000 ms (> ventana de 1 minuto del servidor)', async () => {
      const timeoutSpy = jest.spyOn(global, 'setTimeout');
      global.fetch = jest.fn(async () => ({
        ok: true,
        status: 201,
        headers: new Map([['content-type', 'application/json']]),
        text: async () => JSON.stringify({ status: 'success' }),
      })) as jest.Mock;

      await sendAppReportRequest('tok-abc', sampleBody);
      expect(timeoutSpy).toHaveBeenCalledWith(expect.any(Function), 65000);
      timeoutSpy.mockRestore();
    });

    it('409 app_report_hourly_limit retorna code=hourly_limit con mensaje claro', async () => {
      global.fetch = jest.fn(async () => ({
        ok: false,
        status: 409,
        headers: new Map([['content-type', 'application/json']]),
        text: async () => JSON.stringify({ error: 'app_report_hourly_limit' }),
      })) as jest.Mock;

      const res = await sendAppReportRequest('tok-abc', sampleBody);
      expect(res.ok).toBe(false);
      expect(res.code).toBe('hourly_limit');
      expect(res.status).toBe(409);
      expect(res.userMessage).toContain('10 reportes por hora');
    });

    it('409 app_report_in_progress retorna code=in_progress con guía de espera', async () => {
      global.fetch = jest.fn(async () => ({
        ok: false,
        status: 409,
        headers: new Map([['content-type', 'application/json']]),
        text: async () => JSON.stringify({ error: 'app_report_in_progress' }),
      })) as jest.Mock;

      const res = await sendAppReportRequest('tok-abc', sampleBody);
      expect(res.ok).toBe(false);
      expect(res.code).toBe('in_progress');
      expect(res.status).toBe(409);
      expect(res.userMessage).toContain('1 minuto');
    });

    it('413 Request Entity Too Large retorna code=payload_too_large', async () => {
      global.fetch = jest.fn(async () => ({
        ok: false,
        status: 413,
        headers: new Map([['content-type', 'text/plain']]),
        text: async () => 'Request Entity Too Large\n',
      })) as jest.Mock;

      const res = await sendAppReportRequest('tok-abc', sampleBody);
      expect(res.ok).toBe(false);
      expect(res.code).toBe('payload_too_large');
      expect(res.status).toBe(413);
    });

    it('422 parsea errores de validación y de tipo JSON', async () => {
      global.fetch = jest.fn(async () => ({
        ok: false,
        status: 422,
        headers: new Map([['content-type', 'application/json']]),
        text: async () => JSON.stringify({ errors: { comment: 'too_long', log: 'required' } }),
      })) as jest.Mock;

      const res = await sendAppReportRequest('tok-abc', sampleBody);
      expect(res.ok).toBe(false);
      expect(res.code).toBe('validation_error');
      expect(res.fieldErrors).toEqual({ comment: 'too_long', log: 'required' });
      expect(res.userMessage).toContain('2000 caracteres');

      // Formato B (global_post_specs): tipo JSON incorrecto en raíz sin wrapper errors
      global.fetch = jest.fn(async () => ({
        ok: false,
        status: 422,
        headers: new Map([['content-type', 'application/json']]),
        text: async () => JSON.stringify({ app_version: 'invalid' }),
      })) as jest.Mock;

      const resTypeErr = await sendAppReportRequest('tok-abc', sampleBody);
      expect(resTypeErr.ok).toBe(false);
      expect(resTypeErr.code).toBe('validation_error');
      expect(resTypeErr.fieldErrors).toEqual({ app_version: 'invalid' });
    });

    it('400 Bad Request retorna code=bad_request', async () => {
      global.fetch = jest.fn(async () => ({
        ok: false,
        status: 400,
        headers: new Map([['content-type', 'text/plain']]),
        text: async () => 'Bad Request',
      })) as jest.Mock;

      const res = await sendAppReportRequest('tok-abc', sampleBody);
      expect(res.ok).toBe(false);
      expect(res.code).toBe('bad_request');
      expect(res.status).toBe(400);
    });

    it('404 Not Found retorna code=auth_or_role_denied para desambiguación en contexto', async () => {
      global.fetch = jest.fn(async () => ({
        ok: false,
        status: 404,
        headers: new Map([['content-type', 'text/plain']]),
        text: async () => 'Not Found',
      })) as jest.Mock;

      const res = await sendAppReportRequest('tok-abc', sampleBody);
      expect(res.ok).toBe(false);
      expect(res.code).toBe('auth_or_role_denied');
      expect(res.status).toBe(404);
    });

    it('429 reintenta con backoff y retorna rate_limited si persiste', async () => {
      global.fetch = jest.fn(async () => ({
        ok: false,
        status: 429,
        headers: new Map([['content-type', 'text/plain']]),
        text: async () => 'Too Many Requests',
      })) as jest.Mock;

      const res = await sendAppReportRequest('tok-abc', sampleBody);
      expect(res.ok).toBe(false);
      expect(res.code).toBe('rate_limited');
      expect(res.status).toBe(429);
      expect(global.fetch).toHaveBeenCalledTimes(3); // 1 inicial + 2 reintentos
    });

    it('500 y cierres abruptos de red retornan errores seguros sin lanzar excepción', async () => {
      global.fetch = jest.fn(async () => ({
        ok: false,
        status: 500,
        headers: new Map([['content-type', 'text/plain']]),
        text: async () => 'Internal server error',
      })) as jest.Mock;

      const res500 = await sendAppReportRequest('tok-abc', sampleBody);
      expect(res500.ok).toBe(false);
      expect(res500.code).toBe('server_error');

      global.fetch = jest.fn(async () => {
        throw new Error('Connection reset by peer');
      }) as jest.Mock;

      const resNet = await sendAppReportRequest('tok-abc', sampleBody);
      expect(resNet.ok).toBe(false);
      expect(resNet.code).toBe('network_error');
      expect(resNet.userMessage).toContain('1 minuto');
    });
  });
});
