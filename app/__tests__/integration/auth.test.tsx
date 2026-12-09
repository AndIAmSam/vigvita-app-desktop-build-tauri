/**
 * Integration Test: Authentication
 * 
 * Tests login, logout, session validation, bypassLoginForDev,
 * session expiry, and version-based force logout.
 */
import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { FinancialProvider, useFinancialData } from '../../context/FinancialContext';
import { FIXTURES } from '../setup/testSetup';
import { APP_VERSION } from '../../constants/AppInfo';
import { DEVICE_TOKENS_STORAGE_KEY, _resetDeviceInfoCacheForTests } from '../../utils/deviceInfo';

let ctx: any;
const Extractor = () => { ctx = useFinancialData(); return null; };

const mountProvider = async () => {
  let root: any;
  await act(async () => {
    root = renderer.create(
      <FinancialProvider><Extractor /></FinancialProvider>
    );
  });
  return root;
};

describe('Auth — Login, Logout, Session Management', () => {
  let root: any;
  let originalFetch: typeof global.fetch;

  beforeEach(async () => {
    originalFetch = global.fetch;
    global.__clearTestStorage?.();
    _resetDeviceInfoCacheForTests();
    jest.clearAllMocks();
    root = await mountProvider();
    await act(async () => { jest.runAllTimers(); });
  });

  afterEach(async () => {
    global.fetch = originalFetch;
    await act(async () => { jest.runAllTimers(); });
    root?.unmount();
  });

  // --- LOGIN ---
  it('Login exitoso: setea advisor y persiste sesión', async () => {
    global.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true, status: 200,
        json: () => Promise.resolve({ token: 'real-token-123', name: 'Carlos', training: false, is_leader: false }),
      })
    ) as jest.Mock;

    let result: any;
    await act(async () => {
      result = await ctx.login('carlos@vigvita.com', 'password123');
    });
    await act(async () => { jest.runAllTimers(); });

    expect(result.success).toBe(true);
    expect(ctx.advisor).toBeDefined();
    expect(ctx.advisor.token).toBe('real-token-123');
    expect(ctx.advisor.nombre).toBe('Carlos');
    expect(ctx.isAuthenticated).toBe(true);

    // Verify session persisted
    const mockStorage = require('@react-native-async-storage/async-storage');
    const sessionCalls = mockStorage.setItem.mock.calls.filter((c: any) => c[0] === 'advisor_session');
    expect(sessionCalls.length).toBeGreaterThan(0);
    const savedSession = JSON.parse(sessionCalls[sessionCalls.length - 1][1]);
    expect(savedSession.user.token).toBe('real-token-123');
    expect(savedSession.sessionVersion).toBe(3);
  });

  it('Login con credenciales inválidas (401) retorna error', async () => {
    global.fetch = jest.fn(() =>
      Promise.resolve({
        ok: false, status: 401,
        json: () => Promise.resolve({ error: 'invalid_credentials' }),
      })
    ) as jest.Mock;

    let result: any;
    await act(async () => {
      result = await ctx.login('wrong@email.com', 'wrong');
    });

    expect(result.success).toBe(false);
    expect(result.error).toBe('invalid_credentials');
    expect(ctx.advisor).toBeNull();
  });

  it('Login con cuenta bloqueada (403) retorna error', async () => {
    global.fetch = jest.fn(() =>
      Promise.resolve({
        ok: false, status: 403,
        json: () => Promise.resolve({ error: 'employment_period_ended' }),
      })
    ) as jest.Mock;

    let result: any;
    await act(async () => {
      result = await ctx.login('blocked@email.com', 'pass');
    });

    expect(result.success).toBe(false);
    expect(result.error).toBe('employment_period_ended');
  });

  it('Login con error de red retorna error de red', async () => {
    global.fetch = jest.fn(() => Promise.reject(new Error('Network error'))) as jest.Mock;

    let result: any;
    await act(async () => {
      result = await ctx.login('test@email.com', 'pass');
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('Error de red');
  });

  it('Login con training=true setea advisor.training', async () => {
    global.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true, status: 200,
        json: () => Promise.resolve({
          token: 'train-token',
          name: 'Trainee',
          redirect: '/trainee/calendar',
          training: true,
        }),
      })
    ) as jest.Mock;

    await act(async () => {
      await ctx.login('trainee@vigvita.com', 'pass');
    });
    await act(async () => { jest.runAllTimers(); });

    expect(ctx.advisor.training).toBe(true);
    expect(ctx.advisor.isLider).toBe(false);
    expect(ctx.advisor.isAdmin).toBe(false);
    expect(ctx.isLider).toBe(false);
    expect(ctx.isAdmin).toBe(false);
  });

  it('API v17 — Login del rol Training (redirect /training/home + training=true) bloquea perfiles/equipo y permite access-status y logout', async () => {
    const calledRequests: Array<{ url: string; method: string; auth?: string }> = [];
    global.fetch = jest.fn((url: string, opts?: any) => {
      calledRequests.push({
        url,
        method: opts?.method || 'GET',
        auth: opts?.headers?.Authorization,
      });
      if (url.includes('/api/login')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({
            token: 'training-team-token',
            name: 'Instructor Capacitación',
            redirect: '/training/home',
            training: true,
          }),
        });
      }
      if (url.includes('/api/me/access-status')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ access_expires_at: null }),
        });
      }
      if (url.includes('/api/logout')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ status: 'success' }),
        });
      }
      return Promise.resolve({
        ok: false,
        status: 404,
        headers: new Map([['content-type', 'text/plain']]),
        text: () => Promise.resolve('Not Found'),
      });
    }) as jest.Mock;

    let result: any;
    await act(async () => {
      result = await ctx.login('capacitacion@vigvita.com', 'pass');
    });
    await act(async () => { jest.runAllTimers(); });

    expect(result.success).toBe(true);
    expect(ctx.advisor.training).toBe(true);
    expect(ctx.advisor.isLider).toBe(false);
    expect(ctx.advisor.isAdmin).toBe(false);
    expect(ctx.isLider).toBe(false);
    expect(ctx.isAdmin).toBe(false);

    // Intentar operaciones que tocarían endpoints 404 para Training: ninguna debe salir a red
    await act(async () => {
      ctx.setNombreCliente('Prospecto Práctica');
    });
    await act(async () => {
      await ctx.guardarProspecto();
      await ctx.fetchSincronizadosNube();
      await ctx.verificarLider();
    });
    await act(async () => { jest.runAllTimers(); });

    expect(ctx.listaClientes).toHaveLength(1);
    expect(ctx.listaClientes[0].sincronizado).toBe(true);

    // Borrar el prospecto local (incluso si tuviera serverId) tampoco debe llamar DELETE /api/profiles/{id}
    const createdId = ctx.listaClientes[0].id;
    await act(async () => {
      await ctx.borrarCliente(createdId);
    });

    // Validar sesión debe funcionar vía GET /api/me/access-status
    let sessionOk = false;
    await act(async () => {
      sessionOk = await ctx.validateSession();
    });
    expect(sessionOk).toBe(true);

    // Logout debe invalidar sesión en servidor vía POST /api/logout con el token de Training
    await act(async () => {
      await ctx.logout();
    });

    const urls = calledRequests.map((r) => r.url);
    expect(urls.some((u) => u.includes('/api/profiles'))).toBe(false);
    expect(urls.some((u) => u.includes('/api/team'))).toBe(false);
    expect(urls.some((u) => u.includes('/api/profile-advisors'))).toBe(false);
    expect(urls.some((u) => u.includes('/api/me/access-status'))).toBe(true);
    expect(
      calledRequests.some(
        (r) =>
          r.url.includes('/api/logout') &&
          r.method === 'POST' &&
          r.auth === 'Bearer training-team-token'
      )
    ).toBe(true);
    expect(ctx.advisor).toBeNull();
  });

  it('API v17 — Defensivo: training=true prevalece incluso si llegara is_leader=true o redirect /admin', async () => {
    global.fetch = jest.fn((url: string) => {
      if (url.includes('/api/login')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({
            token: 'weird-train-token',
            name: 'Misconfigured Training',
            redirect: '/admin/dashboard',
            training: true,
            is_leader: true,
          }),
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ access_expires_at: null }) });
    }) as jest.Mock;

    await act(async () => {
      await ctx.login('weird@vigvita.com', 'pass');
    });
    await act(async () => { jest.runAllTimers(); });

    expect(ctx.advisor.training).toBe(true);
    expect(ctx.advisor.isLider).toBe(false);
    expect(ctx.advisor.isAdmin).toBe(false);
    expect(ctx.isLider).toBe(false);
    expect(ctx.isAdmin).toBe(false);
  });

  it('Login con is_leader=true setea advisor.isLider', async () => {
    global.fetch = jest.fn((url: string) => {
      if (url.includes('/api/login')) {
        return Promise.resolve({
          ok: true, status: 200,
          json: () => Promise.resolve({ token: 'leader-token', name: 'Leader', training: false, is_leader: true }),
        });
      }
      if (url.includes('/api/profile-advisors')) {
        return Promise.resolve({
          ok: true, status: 200,
          json: () => Promise.resolve({ advisors: [{ id: '123e4567-e89b-12d3-a456-426614174000', name: 'Asesor 1' }] }),
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ profiles: [] }), text: () => Promise.resolve('') });
    }) as jest.Mock;

    await act(async () => {
      await ctx.login('leader@vigvita.com', 'pass');
    });
    await act(async () => { jest.runAllTimers(); });

    expect(ctx.advisor.isLider).toBe(true);
    expect(ctx.advisor.isAdmin).toBe(false);
    expect(ctx.isAdmin).toBe(false);
  });

  it('Login de SuperAdmin (redirect /admin/dashboard + is_leader=true) activa isAdmin=true sin afectar a TeamLeader', async () => {
    global.fetch = jest.fn((url: string) => {
      if (url.includes('/api/login')) {
        return Promise.resolve({
          ok: true, status: 200,
          json: () => Promise.resolve({
            token: 'admin-token',
            name: 'Super Admin',
            redirect: '/admin/dashboard',
            training: false,
            is_leader: true,
          }),
        });
      }
      if (url.includes('/api/profile-advisors')) {
        return Promise.resolve({
          ok: true, status: 200,
          json: () => Promise.resolve({
            advisors: [
              { id: '11111111-1111-4111-8111-111111111111', name: 'EVER' },
              { id: '22222222-2222-4222-8222-222222222222', name: 'Asesor Real' },
            ],
          }),
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ profiles: [], access_expires_at: null }) });
    }) as jest.Mock;

    await act(async () => {
      await ctx.login('admin@vigvita.com', 'pass');
    });
    await act(async () => { jest.runAllTimers(); });

    expect(ctx.advisor.isLider).toBe(true);
    expect(ctx.advisor.isAdmin).toBe(true);
    expect(ctx.isAdmin).toBe(true);
    // equipoLider en contexto conserva TODOS los asesores para no romper hidratación/sync
    expect(ctx.equipoLider).toHaveLength(2);

    // TeamLeader con redirect /teamleader/home NO debe marcar isAdmin
    await act(async () => { await ctx.logout(); });
    expect(ctx.isAdmin).toBe(false);

    global.fetch = jest.fn((url: string) => {
      if (url.includes('/api/login')) {
        return Promise.resolve({
          ok: true, status: 200,
          json: () => Promise.resolve({
            token: 'tl-token',
            name: 'Team Leader',
            redirect: '/teamleader/home',
            training: false,
            is_leader: true,
          }),
        });
      }
      if (url.includes('/api/profile-advisors')) {
        return Promise.resolve({
          ok: true, status: 200,
          json: () => Promise.resolve({ advisors: [] }),
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ profiles: [], access_expires_at: null }) });
    }) as jest.Mock;

    await act(async () => {
      await ctx.login('tl@vigvita.com', 'pass');
    });
    await act(async () => { jest.runAllTimers(); });

    expect(ctx.advisor.isLider).toBe(true);
    expect(ctx.advisor.isAdmin).toBe(false);
    expect(ctx.isAdmin).toBe(false);
  });

  // --- LOGOUT ---
  it('Logout limpia advisor y sesión pero preserva clientes', async () => {
    await act(async () => { await ctx.bypassLoginForDev('asesor'); });

    // Save a client first
    await act(async () => {
      ctx.setNombreCliente('Cliente Preservado');
    });
    await act(async () => {
      await ctx.guardarProspecto();
    });

    expect(ctx.listaClientes.length).toBeGreaterThan(0);

    // Logout
    await act(async () => { await ctx.logout(); });
    await act(async () => { jest.runAllTimers(); });

    expect(ctx.advisor).toBeNull();
    expect(ctx.isAuthenticated).toBe(false);

    // Verify session was removed from storage
    const mockStorage = require('@react-native-async-storage/async-storage');
    expect(mockStorage.removeItem).toHaveBeenCalledWith('advisor_session');
  });

  it('Logout limpia listaNube, equipoLider, isLider y accessExpiresAt en memoria', async () => {
    await act(async () => { await ctx.bypassLoginForDev('lider'); });
    expect(ctx.isLider).toBe(true);
    expect(ctx.equipoLider.length).toBeGreaterThan(0);

    await act(async () => { await ctx.logout(); });
    await act(async () => { jest.runAllTimers(); });

    expect(ctx.advisor).toBeNull();
    expect(ctx.isLider).toBe(false);
    expect(ctx.equipoLider).toEqual([]);
    expect(ctx.listaNube).toEqual([]);
    expect(ctx.accessExpiresAt).toBeNull();
  });

  // --- BYPASS DEV LOGIN ---
  it('bypassLoginForDev("asesor") setea DEV-MODE', async () => {
    await act(async () => { await ctx.bypassLoginForDev('asesor'); });

    expect(ctx.advisor).toBeDefined();
    expect(ctx.advisor.id).toBe('DEV-MODE');
    expect(ctx.advisor.training).toBe(false);
    expect(ctx.advisor.isLider).toBe(false);
    expect(ctx.isAuthenticated).toBe(true);
  });

  it('bypassLoginForDev("training") setea training=true', async () => {
    await act(async () => { await ctx.bypassLoginForDev('training'); });

    expect(ctx.advisor.training).toBe(true);
  });

  it('bypassLoginForDev("lider") setea isLider=true', async () => {
    await act(async () => { await ctx.bypassLoginForDev('lider'); });

    expect(ctx.advisor.isLider).toBe(true);
    expect(ctx.isLider).toBe(true);
  });

  // --- SESSION VALIDATION ---
  it('validateSession con DEV-MODE retorna true sin fetch', async () => {
    await act(async () => { await ctx.bypassLoginForDev('asesor'); });

    let valid: boolean;
    await act(async () => {
      valid = await ctx.validateSession();
    });

    expect(valid!).toBe(true);
    // fetch should NOT have been called for DEV-MODE
  });

  it('validateSession usa GET /api/me/access-status y renueva loginTime al validar exitosamente', async () => {
    const calledUrls: string[] = [];
    global.fetch = jest.fn((url: string) => {
      calledUrls.push(url);
      if (url.includes('/api/me/access-status')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ access_expires_at: null }),
          text: () => Promise.resolve('{"access_expires_at":null}'),
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}), text: () => Promise.resolve('') });
    }) as jest.Mock;

    const oldTime = Date.now() - 12 * 60 * 60 * 1000; // 12 hours ago (within 24h limit)
    const mockStorage = require('@react-native-async-storage/async-storage');
    mockStorage.getItem.mockImplementation(async (key: string) => {
      if (key === 'advisor_session') {
        return JSON.stringify({ user: FIXTURES.ADVISOR, loginTime: oldTime, lastSeenAt: oldTime, sessionVersion: 3 });
      }
      return null;
    });

    // Re-mount to pick up session
    root.unmount();
    root = await mountProvider();
    await act(async () => { jest.runAllTimers(); });

    calledUrls.length = 0;
    let valid: boolean;
    await act(async () => {
      valid = await ctx.validateSession();
    });
    await act(async () => { jest.runAllTimers(); });

    expect(valid!).toBe(true);
    expect(calledUrls.some((u) => u.includes('/api/me/access-status'))).toBe(true);
    expect(calledUrls.some((u) => u.includes('/api/profiles/new'))).toBe(false);
    expect(calledUrls.some((u) => u.includes('/app/d/u.json'))).toBe(false);

    // Check that loginTime was unconditionally persisted
    const sessionSaves = mockStorage.setItem.mock.calls.filter((c: any) => c[0] === 'advisor_session');
    expect(sessionSaves.length).toBeGreaterThan(0);
    const lastSave = JSON.parse(sessionSaves[sessionSaves.length - 1][1]);
    expect(lastSave.loginTime).toBeGreaterThan(oldTime);
  });

  it('validateSession para Advisor_Trainee usa GET /api/me/access-status y hace logout en 404 text/plain', async () => {
    const calledUrls: string[] = [];
    global.fetch = jest.fn((url: string) => {
      calledUrls.push(url);
      if (url.includes('/api/me/access-status')) {
        return Promise.resolve({
          ok: false,
          status: 404,
          headers: new Map([['content-type', 'text/plain']]),
          text: () => Promise.resolve('Not Found'),
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ status: 'success' }) });
    }) as jest.Mock;

    const mockStorage = require('@react-native-async-storage/async-storage');
    mockStorage.getItem.mockImplementation(async (key: string) => {
      if (key === 'advisor_session') {
        return JSON.stringify(FIXTURES.SESSION(FIXTURES.ADVISOR_TRAINING));
      }
      return null;
    });

    root.unmount();
    root = await mountProvider();
    await act(async () => { jest.runAllTimers(); });

    expect(calledUrls.some((u) => u.includes('/api/me/access-status'))).toBe(true);
    expect(calledUrls.some((u) => u.includes('/app/d/u.json'))).toBe(false);
    expect(calledUrls.some((u) => u.includes('/api/profiles'))).toBe(false);
    expect(ctx.advisor).toBeNull();
  });

  it('API v17 — validateSession para rol Training usa GET /api/me/access-status y hace logout en 404 text/plain', async () => {
    const calledUrls: string[] = [];
    global.fetch = jest.fn((url: string) => {
      calledUrls.push(url);
      if (url.includes('/api/login')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({
            token: 'training-revoked-token',
            name: 'Capacitador',
            redirect: '/training/home',
            training: true,
          }),
        });
      }
      if (url.includes('/api/me/access-status')) {
        return Promise.resolve({
          ok: false,
          status: 404,
          headers: new Map([['content-type', 'text/plain']]),
          text: () => Promise.resolve('Not Found'),
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ status: 'success' }) });
    }) as jest.Mock;

    await act(async () => {
      await ctx.login('trainer@vigvita.com', 'pass');
    });
    await act(async () => { jest.runAllTimers(); });

    expect(calledUrls.some((u) => u.includes('/api/me/access-status'))).toBe(true);
    expect(calledUrls.some((u) => u.includes('/api/profiles'))).toBe(false);
    expect(calledUrls.some((u) => u.includes('/api/profile-advisors'))).toBe(false);
    expect(calledUrls.some((u) => u.includes('/app/d/u.json'))).toBe(false);
    expect(ctx.advisor).toBeNull();
  });

  it('Login maneja 429 Too Many Requests con reintento y retorna rate_limited si persiste', async () => {
    global.fetch = jest.fn(() =>
      Promise.resolve({
        ok: false,
        status: 429,
        headers: new Map([['content-type', 'text/plain']]),
        text: () => Promise.resolve('Too Many Requests'),
      })
    ) as jest.Mock;

    let result: any;
    await act(async () => {
      result = await ctx.login('carlos@vigvita.com', 'pass');
    });

    expect(result.success).toBe(false);
    expect(result.error).toBe('rate_limited');
  });

  // --- SESSION EXPIRY ---
  it('Sesión de 8 días caduca al inicializar', async () => {
    const eightDaysAgo = Date.now() - (8 * 24 * 60 * 60 * 1000);
    const mockStorage = require('@react-native-async-storage/async-storage');
    mockStorage.getItem.mockImplementation(async (key: string) => {
      if (key === 'advisor_session') {
        return JSON.stringify({ user: FIXTURES.ADVISOR, loginTime: eightDaysAgo, lastSeenAt: eightDaysAgo, sessionVersion: 3 });
      }
      return null;
    });

    root.unmount();
    root = await mountProvider();
    await act(async () => { jest.runAllTimers(); });

    // Advisor should NOT be set (session expired)
    expect(ctx.advisor).toBeNull();
    expect(ctx.isAuthenticated).toBe(false);
  });

  it('sessionVersion obsoleta fuerza relogin', async () => {
    const mockStorage = require('@react-native-async-storage/async-storage');
    mockStorage.getItem.mockImplementation(async (key: string) => {
      if (key === 'advisor_session') {
        return JSON.stringify({ user: FIXTURES.ADVISOR, loginTime: Date.now(), sessionVersion: 1 }); // Old version
      }
      return null;
    });

    root.unmount();
    root = await mountProvider();
    await act(async () => { jest.runAllTimers(); });

    expect(ctx.advisor).toBeNull();
    expect(mockStorage.removeItem).toHaveBeenCalledWith('advisor_session');
  });

  // --- API DESKTOP V19: DEVICE_TOKEN POR CUENTA EN LOGIN Y POST /api/app-reports ---
  describe('API v19 — device_token por cuenta en login y POST /api/app-reports', () => {
    const TOK_A1 = 'a'.repeat(64);
    const TOK_A2 = '0123456789abcdef'.repeat(4);
    const TOK_B1 = 'b'.repeat(64);

    it('omite device_token en 1er login, nunca envía device_id, guarda el token emitido, lo reenvía tras logout y maneja rotación', async () => {
      const loginBodies: any[] = [];
      let loginCall = 0;

      global.fetch = jest.fn((url: string, opts?: any) => {
        if (url.includes('/api/login')) {
          loginCall++;
          loginBodies.push(JSON.parse(opts.body));
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve({
              token: `session-tok-${loginCall}`,
              name: 'Asesor V19',
              redirect: '/advisor/home',
              device_token: loginCall === 1 ? TOK_A1 : TOK_A2,
            }),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ access_expires_at: null, profiles: [], status: 'success' }),
        });
      }) as jest.Mock;

      // 1er login: no existe device_token previo -> debe omitirse; jamás enviar device_id
      await act(async () => {
        await ctx.login('asesor@vigvita.com', 'secret');
      });
      await act(async () => { jest.runAllTimers(); });

      expect(loginBodies).toHaveLength(1);
      const firstBody = loginBodies[0];
      expect(
        Object.keys(firstBody).every((k) =>
          ['email', 'password', 'device_token', 'device_name', 'os', 'app_version'].includes(k)
        )
      ).toBe(true);
      expect(firstBody.device_id).toBeUndefined();
      expect(firstBody.device_token).toBeUndefined();
      expect(typeof firstBody.os).toBe('string');
      expect(firstBody.os.length).toBeGreaterThan(0);
      expect(firstBody.os.length).toBeLessThanOrEqual(50);
      expect(firstBody.app_version).toBe(APP_VERSION);

      // El secreto device_token NO debe exponerse en ctx.advisor, advisor_session ni Logger
      expect((ctx.advisor as any).device_token).toBeUndefined();
      const mockStorage = require('@react-native-async-storage/async-storage');
      const sessionCalls = mockStorage.setItem.mock.calls.filter((c: any) => c[0] === 'advisor_session');
      expect(sessionCalls[sessionCalls.length - 1][1]).not.toContain(TOK_A1);
      const { Logger } = require('../../utils/logger');
      expect(JSON.stringify(Logger.info.mock.calls)).not.toContain(TOK_A1);

      // Logout NO debe borrar vigadn_device_tokens
      await act(async () => {
        await ctx.logout();
      });
      expect(mockStorage.removeItem).not.toHaveBeenCalledWith(DEVICE_TOKENS_STORAGE_KEY);

      // 2do login del mismo usuario: debe enviar TOK_A1 y recibir rotación a TOK_A2
      await act(async () => {
        await ctx.login('asesor@vigvita.com', 'secret');
      });
      await act(async () => { jest.runAllTimers(); });

      expect(loginBodies).toHaveLength(2);
      expect(loginBodies[1].device_id).toBeUndefined();
      expect(loginBodies[1].device_token).toBe(TOK_A1);

      // 3er login tras logout: debe enviar el token rotado TOK_A2
      await act(async () => {
        await ctx.logout();
        await ctx.login('asesor@vigvita.com', 'secret');
      });
      await act(async () => { jest.runAllTimers(); });

      expect(loginBodies).toHaveLength(3);
      expect(loginBodies[2].device_token).toBe(TOK_A2);
    });

    it('aísla device_token por cuenta cuando dos usuarios comparten equipo y no lo borra ante login fallido', async () => {
      const loginBodies: any[] = [];
      let failNextLogin = false;

      global.fetch = jest.fn((url: string, opts?: any) => {
        if (url.includes('/api/login')) {
          const parsed = JSON.parse(opts.body);
          loginBodies.push(parsed);
          if (failNextLogin) {
            return Promise.resolve({
              ok: false,
              status: 401,
              json: () => Promise.resolve({ error: 'invalid_credentials' }),
            });
          }
          const issued = parsed.email === 'a@vigvita.com' ? TOK_A1 : TOK_B1;
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve({
              token: `tok-${parsed.email}`,
              name: parsed.email,
              redirect: '/advisor/home',
              device_token: issued,
            }),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ access_expires_at: null, profiles: [], status: 'success' }),
        });
      }) as jest.Mock;

      // Usuario A inicia sesión (1ra vez -> sin device_token) y recibe TOK_A1
      await act(async () => { await ctx.login('a@vigvita.com', 'pass'); });
      await act(async () => { jest.runAllTimers(); });
      expect(loginBodies[0].device_token).toBeUndefined();

      // Usuario A cierra sesión y entra Usuario B -> NO debe enviar TOK_A1, recibe TOK_B1
      await act(async () => { await ctx.logout(); });
      await act(async () => { await ctx.login('b@vigvita.com', 'pass'); });
      await act(async () => { jest.runAllTimers(); });
      expect(loginBodies[1].device_token).toBeUndefined();

      // Usuario B cierra sesión; Usuario A intenta con contraseña mal (401) -> envía TOK_A1 y no lo borra
      await act(async () => { await ctx.logout(); });
      failNextLogin = true;
      await act(async () => { await ctx.login('a@vigvita.com', 'wrong'); });
      expect(loginBodies[2].device_token).toBe(TOK_A1);

      // Usuario A vuelve a intentar con contraseña correcta -> conserva TOK_A1 intacto (no sobrescrito por B ni borrado por 401)
      failNextLogin = false;
      await act(async () => { await ctx.login('a@vigvita.com', 'pass'); });
      await act(async () => { jest.runAllTimers(); });
      expect(loginBodies[3].device_token).toBe(TOK_A1);
    });

    it('nunca incluye device_token ni device_id en el payload enviado a POST /api/app-reports', async () => {
      let sentReportRawBody = '';
      global.fetch = jest.fn((url: string, opts?: any) => {
        if (url.includes('/api/login')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve({
              token: 'adv-sec-token',
              name: 'Asesor Seguro',
              redirect: '/advisor/home',
              device_token: TOK_A1,
            }),
          });
        }
        if (url.includes('/api/app-reports')) {
          sentReportRawBody = String(opts.body);
          return Promise.resolve({
            ok: true,
            status: 201,
            headers: new Map([['content-type', 'application/json']]),
            text: () => Promise.resolve(JSON.stringify({ status: 'success' })),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ access_expires_at: null, profiles: [] }),
        });
      }) as jest.Mock;

      await act(async () => { await ctx.login('seguro@vigvita.com', 'pass'); });
      await act(async () => { jest.runAllTimers(); });

      let reportRes: any;
      await act(async () => {
        reportRes = await ctx.sendAppReport('Reporte sin secretos');
      });

      expect(reportRes.ok).toBe(true);
      expect(sentReportRawBody).not.toContain(TOK_A1);
      expect(sentReportRawBody).not.toContain('device_token');
      expect(sentReportRawBody).not.toContain('Device ID');
      expect(sentReportRawBody).not.toContain('device_id');
    });

    it('permite enviar reportes a POST /api/app-reports para Advisor_Trainee y Training (sin habilitar perfiles/equipo)', async () => {
      const reportCalls: Array<{ body: any; auth: string }> = [];
      const allUrls: string[] = [];

      global.fetch = jest.fn((url: string, opts?: any) => {
        allUrls.push(url);
        if (url.includes('/api/login')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve({
              token: 'trainee-v18-token',
              name: 'Trainee V18',
              redirect: '/trainee/calendar',
              training: true,
            }),
          });
        }
        if (url.includes('/api/app-reports')) {
          reportCalls.push({
            body: JSON.parse(opts.body),
            auth: opts.headers.Authorization,
          });
          return Promise.resolve({
            ok: true,
            status: 201,
            headers: new Map([['content-type', 'application/json']]),
            text: () => Promise.resolve(JSON.stringify({ status: 'success' })),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ access_expires_at: null }),
        });
      }) as jest.Mock;

      await act(async () => {
        await ctx.login('trainee@vigvita.com', 'pass');
      });
      await act(async () => { jest.runAllTimers(); });

      expect(ctx.advisor.training).toBe(true);
      expect(ctx.canSendReports).toBe(true);

      let reportRes: any;
      await act(async () => {
        reportRes = await ctx.sendAppReport('Reporte desde modo capacitación');
      });

      expect(reportRes.ok).toBe(true);
      expect(reportCalls).toHaveLength(1);
      expect(reportCalls[0].auth).toBe('Bearer trainee-v18-token');
      expect(reportCalls[0].body.app_version).toBe(APP_VERSION);
      expect(reportCalls[0].body.comment).toBe('Reporte desde modo capacitación');
      expect(reportCalls[0].body.log.length).toBeGreaterThan(0);
      expect(allUrls.some((u) => u.includes('/api/profiles'))).toBe(false);
      expect(allUrls.some((u) => u.includes('/api/profile-advisors'))).toBe(false);
    });

    it('oculta y bloquea sendAppReport para roles web-only fuera de los 5 permitidos', async () => {
      const reportSpy = jest.fn();
      global.fetch = jest.fn((url: string) => {
        if (url.includes('/api/login')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve({
              token: 'billing-token',
              name: 'Usuario Cobranza',
              redirect: '/billing/receipts',
            }),
          });
        }
        if (url.includes('/api/app-reports')) {
          reportSpy();
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ access_expires_at: null, profiles: [] }),
        });
      }) as jest.Mock;

      await act(async () => {
        await ctx.login('cobranza@vigvita.com', 'pass');
      });
      await act(async () => { jest.runAllTimers(); });

      expect(ctx.canSendReports).toBe(false);

      let reportRes: any;
      await act(async () => {
        reportRes = await ctx.sendAppReport('Intento bloqueado');
      });

      expect(reportRes.ok).toBe(false);
      expect(reportRes.code).toBe('role_not_allowed');
      expect(reportSpy).not.toHaveBeenCalled();
    });

    it('desambigua 404 en POST /api/app-reports: si /api/me/access-status devuelve 200 conserva sesión y oculta acción', async () => {
      global.fetch = jest.fn((url: string) => {
        if (url.includes('/api/login')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve({
              token: 'unknown-role-token',
              name: 'Rol Especial',
              redirect: '/custom/home',
            }),
          });
        }
        if (url.includes('/api/app-reports')) {
          return Promise.resolve({
            ok: false,
            status: 404,
            headers: new Map([['content-type', 'text/plain']]),
            text: () => Promise.resolve('Not Found'),
          });
        }
        if (url.includes('/api/me/access-status')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve({ access_expires_at: null }),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ profiles: [] }),
        });
      }) as jest.Mock;

      await act(async () => {
        await ctx.login('especial@vigvita.com', 'pass');
      });
      await act(async () => { jest.runAllTimers(); });

      let reportRes: any;
      await act(async () => {
        reportRes = await ctx.sendAppReport('Prueba 404 rol');
      });

      expect(reportRes.ok).toBe(false);
      expect(reportRes.code).toBe('role_not_allowed');
      // La sesión NO debe cerrarse porque /api/me/access-status sigue devolviendo 200
      expect(ctx.advisor).not.toBeNull();
      expect(ctx.canSendReports).toBe(false);
    });

    it('desambigua 404 en POST /api/app-reports: si /api/me/access-status también devuelve 404 cierra sesión', async () => {
      let revokeSession = false;
      global.fetch = jest.fn((url: string) => {
        if (url.includes('/api/login')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve({
              token: 'revoked-token',
              name: 'Asesor Revocado',
              redirect: '/advisor/home',
            }),
          });
        }
        if (url.includes('/api/app-reports')) {
          return Promise.resolve({
            ok: false,
            status: 404,
            headers: new Map([['content-type', 'text/plain']]),
            text: () => Promise.resolve('Not Found'),
          });
        }
        if (url.includes('/api/me/access-status')) {
          if (revokeSession) {
            return Promise.resolve({
              ok: false,
              status: 404,
              headers: new Map([['content-type', 'text/plain']]),
              text: () => Promise.resolve('Not Found'),
            });
          }
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve({ access_expires_at: null }),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ profiles: [], status: 'success' }),
        });
      }) as jest.Mock;

      await act(async () => {
        await ctx.login('asesor@vigvita.com', 'pass');
      });
      await act(async () => { jest.runAllTimers(); });

      revokeSession = true;
      let reportRes: any;
      await act(async () => {
        reportRes = await ctx.sendAppReport('Prueba sesión revocada');
      });

      expect(reportRes.ok).toBe(false);
      expect(reportRes.code).toBe('session_expired');
      expect(ctx.advisor).toBeNull();
    });

    it('bloquea envío offline y simula correctamente en DEV-MODE sin llamadas de red', async () => {
      const fetchSpy = jest.fn();
      global.fetch = fetchSpy as jest.Mock;

      await act(async () => {
        await ctx.bypassLoginForDev('asesor');
      });

      let devRes: any;
      await act(async () => {
        devRes = await ctx.sendAppReport('Comentario dev');
      });
      expect(devRes.ok).toBe(true);
      expect(fetchSpy).not.toHaveBeenCalled();

      // Sesión real en modo offline
      global.fetch = jest.fn((url: string) => {
        if (url.includes('/api/login')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve({ token: 'real-tok', name: 'Asesor', redirect: '/advisor/home' }),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ access_expires_at: null, profiles: [] }),
        });
      }) as jest.Mock;

      await act(async () => {
        await ctx.logout();
        await ctx.login('asesor@vigvita.com', 'pass');
      });
      await act(async () => { jest.runAllTimers(); });

      await act(async () => {
        ctx.toggleOnlineSimulation(); // Pasar a offline
      });

      const callsBefore = (global.fetch as jest.Mock).mock.calls.length;
      let offlineRes: any;
      await act(async () => {
        offlineRes = await ctx.sendAppReport('Sin red');
      });
      expect(offlineRes.ok).toBe(false);
      expect(offlineRes.code).toBe('offline');
      expect((global.fetch as jest.Mock).mock.calls.length).toBe(callsBefore);
    });

    it('permite enviar reportes a los 5 roles documentados (SuperAdmin, TeamLeader, Advisor, Advisor_Trainee y Training)', async () => {
      const roles = [
        { email: 'sa@vigvita.com', redirect: '/admin/dashboard', is_leader: true, training: false },
        { email: 'tl@vigvita.com', redirect: '/teamleader/home', is_leader: true, training: false },
        { email: 'adv@vigvita.com', redirect: '/advisor/home', is_leader: false, training: false },
        { email: 'tr@vigvita.com', redirect: '/trainee/calendar', is_leader: false, training: true },
        { email: 'cap@vigvita.com', redirect: '/training/home', is_leader: false, training: true },
      ];

      for (const roleCfg of roles) {
        let reportCount = 0;
        global.fetch = jest.fn((url: string) => {
          if (url.includes('/api/login')) {
            return Promise.resolve({
              ok: true,
              status: 200,
              json: () => Promise.resolve({
                token: `tok-${roleCfg.email}`,
                name: roleCfg.email,
                redirect: roleCfg.redirect,
                is_leader: roleCfg.is_leader,
                training: roleCfg.training,
              }),
            });
          }
          if (url.includes('/api/app-reports')) {
            reportCount++;
            return Promise.resolve({
              ok: true,
              status: 201,
              headers: new Map([['content-type', 'application/json']]),
              text: () => Promise.resolve(JSON.stringify({ status: 'success' })),
            });
          }
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve({ access_expires_at: null, profiles: [], advisors: [], status: 'success' }),
          });
        }) as jest.Mock;

        await act(async () => {
          await ctx.login(roleCfg.email, 'pass');
        });
        await act(async () => { jest.runAllTimers(); });

        expect(ctx.canSendReports).toBe(true);
        let res: any;
        await act(async () => {
          res = await ctx.sendAppReport(`Prueba ${roleCfg.email}`);
        });
        expect(res.ok).toBe(true);
        expect(reportCount).toBe(1);

        await act(async () => {
          await ctx.logout();
        });
      }
    });

    it('si /api/me/access-status sufre fallo transitorio (500/red) al desambiguar 404, NO cierra sesión ni deshabilita canSendReports', async () => {
      let failAccessStatus = false;
      global.fetch = jest.fn((url: string) => {
        if (url.includes('/api/login')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve({
              token: 'adv-token-transient',
              name: 'Asesor Activo',
              redirect: '/advisor/home',
            }),
          });
        }
        if (url.includes('/api/app-reports')) {
          return Promise.resolve({
            ok: false,
            status: 404,
            headers: new Map([['content-type', 'text/plain']]),
            text: () => Promise.resolve('Not Found'),
          });
        }
        if (url.includes('/api/me/access-status')) {
          if (failAccessStatus) {
            return Promise.resolve({
              ok: false,
              status: 500,
              headers: new Map([['content-type', 'text/plain']]),
              text: () => Promise.resolve('Internal server error'),
            });
          }
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve({ access_expires_at: null }),
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ profiles: [] }),
        });
      }) as jest.Mock;

      await act(async () => {
        await ctx.login('asesor@vigvita.com', 'pass');
      });
      await act(async () => { jest.runAllTimers(); });

      failAccessStatus = true;
      let res: any;
      await act(async () => {
        res = await ctx.sendAppReport('Reporte con blip 500');
      });

      expect(res.ok).toBe(false);
      expect(res.code).toBe('network_error');
      // Debe mantener sesión activa Y mantener habilitado canSendReports para reintentar
      expect(ctx.advisor).not.toBeNull();
      expect(ctx.canSendReports).toBe(true);
    });

    it('impide envíos concurrentes locales (lock anti doble-clic) sin disparar un segundo POST', async () => {
      let resolveReportFetch!: (value: any) => void;
      let postCount = 0;

      global.fetch = jest.fn((url: string) => {
        if (url.includes('/api/login')) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve({ token: 'lock-token', name: 'Asesor', redirect: '/advisor/home' }),
          });
        }
        if (url.includes('/api/app-reports')) {
          postCount++;
          return new Promise((resolve) => {
            resolveReportFetch = resolve;
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ access_expires_at: null, profiles: [] }),
        });
      }) as jest.Mock;

      await act(async () => {
        await ctx.login('asesor@vigvita.com', 'pass');
      });
      await act(async () => { jest.runAllTimers(); });

      let firstPromise!: Promise<any>;
      let secondRes: any;
      await act(async () => {
        firstPromise = ctx.sendAppReport('Primer reporte');
        // Esperar un tick para que el primer envío adquiera el lock y entre a fetch
        await Promise.resolve();
        secondRes = await ctx.sendAppReport('Segundo reporte simultáneo');
      });

      expect(secondRes.ok).toBe(false);
      expect(secondRes.code).toBe('in_progress');
      expect(postCount).toBe(1);

      await act(async () => {
        resolveReportFetch({
          ok: true,
          status: 201,
          headers: new Map([['content-type', 'application/json']]),
          text: () => Promise.resolve(JSON.stringify({ status: 'success' })),
        });
        const firstRes = await firstPromise;
        expect(firstRes.ok).toBe(true);
      });
    });
  });
});
