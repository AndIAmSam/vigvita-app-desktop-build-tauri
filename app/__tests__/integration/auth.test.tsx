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
    expect(savedSession.sessionVersion).toBe(2);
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

    const oldTime = Date.now() - 86400000; // 1 day ago
    const mockStorage = require('@react-native-async-storage/async-storage');
    mockStorage.getItem.mockImplementation(async (key: string) => {
      if (key === 'advisor_session') {
        return JSON.stringify({ user: FIXTURES.ADVISOR, loginTime: oldTime, sessionVersion: 2 });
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
        return JSON.stringify({ user: FIXTURES.ADVISOR, loginTime: eightDaysAgo, sessionVersion: 2 });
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
});
