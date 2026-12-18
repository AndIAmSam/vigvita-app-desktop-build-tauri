/**
 * Integration & Unit Tests: Security Hardening (Bloque A)
 *
 * Verifica:
 * - Erradicación de DEV-MODE en producción (__DEV__ === false)
 * - Límite estricto offline de 24h en arranque y en ejecución en vivo
 * - Detección de manipulación de reloj (clock rollback y loginTime futuro)
 * - Persistencia de accessExpiresAt entre reinicios offline
 * - Purga total ante revocación/403 vs. aislamiento por cuenta en logout manual
 * - Cero PII de prospectos en Logger.info
 * - Revocación uniforme en cargarProspecto y verificarLider
 * - Puente IPC de Tauri (secureStorage, check_session_online, wipe_all_local_data)
 */
import React from 'react';
import { Platform } from 'react-native';
import renderer, { act } from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  FinancialProvider,
  useFinancialData,
  APP_SESSION_VERSION,
} from '../../context/FinancialContext';
import {
  MAX_OFFLINE_MS,
  LAST_SEEN_STORAGE_KEY,
  CLIENTS_DB_OWNER_KEY,
  getPendingClientsKeyForAccount,
  secureStorage,
  verifySessionWithTauri,
  syncUpdaterSessionWithTauri,
  clearUpdaterSessionWithTauri,
  wipeNativeStorage,
  evaluateOfflineWindow,
} from '../../utils/secureBridge';
import { DEVICE_TOKENS_STORAGE_KEY } from '../../utils/deviceInfo';
import { APP_VERSION } from '../../constants/AppInfo';
import { FIXTURES } from '../setup/testSetup';

let ctx: any;
const Extractor = () => {
  ctx = useFinancialData();
  return null;
};

const mountProvider = async () => {
  let root: any;
  await act(async () => {
    root = renderer.create(
      <FinancialProvider>
        <Extractor />
      </FinancialProvider>
    );
  });
  return root;
};

describe('Security Hardening — Auth, Offline 24h, Purge & Bridge', () => {
  let root: any;
  let originalFetch: typeof global.fetch;
  const origDev = (global as any).__DEV__;

  beforeEach(() => {
    originalFetch = global.fetch;
    (global as any).__DEV__ = true;
    global.__clearTestStorage?.();
    jest.clearAllMocks();
  });

  afterEach(async () => {
    (global as any).__DEV__ = origDev;
    global.fetch = originalFetch;
    await act(async () => {
      jest.runAllTimers();
    });
    root?.unmount();
    root = null;
  });

  describe('1. Erradicación de DEV-MODE en producción (__DEV__ === false)', () => {
    it('bypassLoginForDev y toggleOnlineSimulation no tienen efecto cuando __DEV__ === false', async () => {
      (global as any).__DEV__ = false;
      root = await mountProvider();

      await act(async () => {
        await ctx.bypassLoginForDev('admin');
      });

      expect(ctx.advisor).toBeNull();
      expect(ctx.isAuthenticated).toBe(false);

      const initialOnline = ctx.isOnline;
      act(() => {
        ctx.toggleOnlineSimulation();
      });
      expect(ctx.isOnline).toBe(initialOnline);
    });

    it('init() rechaza y purga una sesión DEV-MODE forjada en disco cuando __DEV__ === false', async () => {
      (global as any).__DEV__ = false;
      const now = Date.now();
      await AsyncStorage.setItem(
        'advisor_session',
        JSON.stringify({
          user: {
            id: 'DEV-MODE',
            nombre: 'Atacante',
            email: 'attacker@comp.com',
            token: 'dev-fake-token',
          },
          loginTime: now,
          lastSeenAt: now,
          sessionVersion: APP_SESSION_VERSION,
        })
      );
      await AsyncStorage.setItem('clientes_archive_db', JSON.stringify([FIXTURES.SAVED_CLIENT()]));

      root = await mountProvider();
      await act(async () => {
        jest.runAllTimers();
      });

      expect(ctx.advisor).toBeNull();
      expect(ctx.isAuthenticated).toBe(false);
      expect(await AsyncStorage.getItem('advisor_session')).toBeNull();
      expect(await AsyncStorage.getItem('clientes_archive_db')).toBeNull();
    });
  });

  describe('2. Límite estricto offline de 24 horas y anti-clock-rollback', () => {
    it('expira sesión de 25 horas al arrancar: cierra sesión, purga archivo/sesión y aísla solo pendientes por cuenta (recuperables en lunes o purgados en 403)', async () => {
      const twentyFiveHoursAgo = Date.now() - (MAX_OFFLINE_MS + 60 * 60 * 1000);
      await AsyncStorage.setItem(
        'advisor_session',
        JSON.stringify({
          user: FIXTURES.ADVISOR,
          loginTime: twentyFiveHoursAgo,
          lastSeenAt: twentyFiveHoursAgo,
          sessionVersion: APP_SESSION_VERSION,
        })
      );
      const pendingClient = FIXTURES.PENDING_CLIENT({ nombre: 'Cita Campo Viernes' });
      const syncedClient = FIXTURES.SAVED_CLIENT({ nombre: 'Ya Sincronizado' });
      await AsyncStorage.setItem('clientes_db', JSON.stringify([pendingClient, syncedClient]));
      await AsyncStorage.setItem('clientes_archive_db', JSON.stringify([syncedClient]));

      root = await mountProvider();
      await act(async () => {
        jest.runAllTimers();
      });

      expect(ctx.advisor).toBeNull();
      expect(ctx.listaClientes).toEqual([]);
      expect(await AsyncStorage.getItem('advisor_session')).toBeNull();
      expect(await AsyncStorage.getItem('clientes_db')).toBeNull();
      expect(await AsyncStorage.getItem('clientes_archive_db')).toBeNull();

      // Solo el ADN no sincronizado se aísla bajo la clave de la cuenta; el sincronizado fue purgado
      const pendingKey = getPendingClientsKeyForAccount(FIXTURES.ADVISOR.email)!;
      const stashedRaw = await AsyncStorage.getItem(pendingKey);
      expect(stashedRaw).toContain('Cita Campo Viernes');
      expect(stashedRaw).not.toContain('Ya Sincronizado');

      // Al iniciar sesión el lunes con acceso vigente (200 OK), recupera su pendiente de campo
      global.fetch = jest.fn(async (url: string): Promise<any> => {
        if (url.includes('/api/login')) {
          return {
            ok: true,
            status: 200,
            headers: new Map([['date', new Date().toUTCString()]]),
            json: async () => ({
              token: 'fresh-monday-tok',
              name: FIXTURES.ADVISOR.nombre,
              redirect: '/advisor/home',
              training: false,
              is_leader: false,
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          headers: new Map([['date', new Date().toUTCString()]]),
          json: async () => ({ access_expires_at: null, profiles: [] }),
        };
      }) as jest.Mock;

      await act(async () => {
        const res = await ctx.login(FIXTURES.ADVISOR.email, 'valid-pass');
        expect(res.success).toBe(true);
      });

      expect(ctx.listaClientes).toHaveLength(1);
      expect(ctx.listaClientes[0].nombre).toBe('Cita Campo Viernes');
      expect(await AsyncStorage.getItem(pendingKey)).toBeNull();
    });

    it('rechaza sesión sin loginTime (elimina fallback legacy a Date.now())', async () => {
      await AsyncStorage.setItem(
        'advisor_session',
        JSON.stringify({
          user: FIXTURES.ADVISOR,
          sessionVersion: APP_SESSION_VERSION,
        })
      );

      root = await mountProvider();
      await act(async () => {
        jest.runAllTimers();
      });

      expect(ctx.advisor).toBeNull();
      expect(await AsyncStorage.getItem('advisor_session')).toBeNull();
    });

    it('detecta loginTime forjado en el futuro y retroceso del reloj del sistema', async () => {
      const now = Date.now();
      const futureLogin = now + 2 * 24 * 60 * 60 * 1000;
      const evalFuture = await evaluateOfflineWindow({
        loginTime: futureLogin,
        nowMs: now,
      });
      expect(evalFuture.valid).toBe(false);
      expect(evalFuture.reason).toBe('clock_rollback');

      // Simular marca de tiempo previa de hace 10 minutos cuando el reloj actual se atrasó 2 horas
      await AsyncStorage.setItem(LAST_SEEN_STORAGE_KEY, String(now));
      const rolledBackNow = now - 2 * 60 * 60 * 1000;
      const evalRollback = await evaluateOfflineWindow({
        loginTime: rolledBackNow - 60 * 60 * 1000,
        nowMs: rolledBackNow,
      });
      expect(evalRollback.valid).toBe(false);
      expect(evalRollback.reason).toBe('clock_rollback');
    });

    it('validateSession en vivo expulsa si excede 24h incluso con red caída / dominio bloqueado', async () => {
      const now = Date.now();
      await AsyncStorage.setItem(
        'advisor_session',
        JSON.stringify({
          user: FIXTURES.ADVISOR,
          loginTime: now,
          lastSeenAt: now,
          sessionVersion: APP_SESSION_VERSION,
        })
      );

      // Red bloqueada (p. ej. archivo hosts bloqueando panel.vigvita.com.mx)
      global.fetch = jest.fn(() => Promise.reject(new Error('Network blocked'))) as jest.Mock;

      root = await mountProvider();
      await act(async () => {
        jest.runAllTimers();
      });

      // Dentro de las 24h: permite trabajo offline acotado
      expect(ctx.advisor).not.toBeNull();

      // Simular que pasan 25 horas con la app abierta y sin poder contactar al servidor
      const origNow = Date.now;
      Date.now = () => now + MAX_OFFLINE_MS + 60 * 60 * 1000;
      try {
        let valid = true;
        await act(async () => {
          valid = await ctx.validateSession();
        });
        expect(valid).toBe(false);
        expect(ctx.advisor).toBeNull();
        expect(await AsyncStorage.getItem('advisor_session')).toBeNull();
      } finally {
        Date.now = origNow;
      }
    });

    it('validateSession tolera reloj local desfasado en usuario activo (200 OK) pero expulsa si access_expires_at ya venció en hora real del servidor', async () => {
      const now = Date.now();
      const serverAhead20Min = new Date(now + 20 * 60 * 1000).toUTCString();
      await AsyncStorage.setItem(
        'advisor_session',
        JSON.stringify({
          user: FIXTURES.ADVISOR,
          loginTime: now,
          lastSeenAt: now,
          sessionVersion: APP_SESSION_VERSION,
        })
      );

      // Caso A: Usuario legítimo con laptop Windows 20 min atrasada y sin fecha de expiración -> NO debe bloquearse
      let mockAccessExpiresAt: string | null = null;
      let mockServerDate = serverAhead20Min;

      global.fetch = jest.fn(async (url: string): Promise<any> => {
        if (url.includes('/api/me/access-status')) {
          return {
            ok: true,
            status: 200,
            headers: new Map([['date', mockServerDate]]),
            json: async () => ({ access_expires_at: mockAccessExpiresAt }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ profiles: [], status: 'success' }) };
      }) as jest.Mock;

      root = await mountProvider();
      await act(async () => {
        jest.runAllTimers();
      });

      expect(ctx.advisor).not.toBeNull();

      // Caso B: El usuario atrasa su reloj 2h respecto al servidor para burlar access_expires_at -> DEBE ser expulsado y purgado
      const serverAhead2HoursMs = now + 2 * 60 * 60 * 1000;
      mockServerDate = new Date(serverAhead2HoursMs).toUTCString();
      // access_expires_at es +1h desde el reloj local falso, pero ya pasó hace 1h según el servidor
      mockAccessExpiresAt = new Date(now + 60 * 60 * 1000).toISOString();

      await AsyncStorage.setItem('clientes_db', JSON.stringify([FIXTURES.PENDING_CLIENT()]));
      const pendingKey = getPendingClientsKeyForAccount(FIXTURES.ADVISOR.email)!;
      await AsyncStorage.setItem(pendingKey, JSON.stringify([FIXTURES.PENDING_CLIENT()]));

      let stillValid = true;
      await act(async () => {
        stillValid = await ctx.validateSession({ forceNetwork: true });
      });

      expect(stillValid).toBe(false);
      expect(ctx.advisor).toBeNull();
      expect(await AsyncStorage.getItem('advisor_session')).toBeNull();
      expect(await AsyncStorage.getItem('clientes_db')).toBeNull();
      expect(await AsyncStorage.getItem(pendingKey)).toBeNull();
    });

    it('validateSession aplica cooldown de 60s (anti-429 en Alt-Tab/Zoom/PDF) y deduplica llamadas concurrentes', async () => {
      const now = Date.now();
      await AsyncStorage.setItem(
        'advisor_session',
        JSON.stringify({
          user: FIXTURES.ADVISOR,
          loginTime: now,
          lastSeenAt: now,
          sessionVersion: APP_SESSION_VERSION,
        })
      );

      let accessStatusHits = 0;
      global.fetch = jest.fn(async (url: string): Promise<any> => {
        if (url.includes('/api/me/access-status')) {
          accessStatusHits++;
          return {
            ok: true,
            status: 200,
            headers: new Map([['date', new Date().toUTCString()]]),
            json: async () => ({ access_expires_at: null }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ profiles: [] }) };
      }) as jest.Mock;

      root = await mountProvider();
      await act(async () => {
        jest.runAllTimers();
      });

      const hitsAfterBoot = accessStatusHits;
      expect(hitsAfterBoot).toBe(1);

      // Múltiples eventos de foco / visibilidad / botón PDF dentro de 60s -> 0 peticiones extra
      await act(async () => {
        const r1 = await ctx.validateSession({ forceNetwork: false });
        const r2 = await ctx.validateSession({ forceNetwork: false });
        expect(r1).toBe(true);
        expect(r2).toBe(true);
      });
      expect(accessStatusHits).toBe(hitsAfterBoot);

      // Llamadas concurrentes con forceNetwork: true -> se fusionan en una sola petición en vuelo
      await act(async () => {
        const [c1, c2, c3] = await Promise.all([
          ctx.validateSession({ forceNetwork: true }),
          ctx.validateSession({ forceNetwork: true }),
          ctx.validateSession({ forceNetwork: true }),
        ]);
        expect(c1).toBe(true);
        expect(c2).toBe(true);
        expect(c3).toBe(true);
      });
      expect(accessStatusHits).toBe(hitsAfterBoot + 1);
    });

    it('un login fresco confirmado por el servidor recalibra el reloj monotónico local (sin bucles de bloqueo tras ajuste NTP/zona horaria)', async () => {
      // Simular marca previa 3 horas adelante (p. ej. cambio de zona horaria o reloj corregido por NTP)
      await AsyncStorage.setItem(LAST_SEEN_STORAGE_KEY, String(Date.now() + 3 * 60 * 60 * 1000));

      global.fetch = jest.fn(async (url: string): Promise<any> => {
        if (url.includes('/api/login')) {
          return {
            ok: true,
            status: 200,
            headers: new Map([['date', new Date().toUTCString()]]),
            json: async () => ({
              token: 'recalibrated-tok',
              name: FIXTURES.ADVISOR.nombre,
              redirect: '/advisor/home',
              training: false,
              is_leader: false,
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          headers: new Map([['date', new Date().toUTCString()]]),
          json: async () => ({ access_expires_at: null, profiles: [] }),
        };
      }) as jest.Mock;

      root = await mountProvider();
      await act(async () => {
        const res = await ctx.login(FIXTURES.ADVISOR.email, 'pass');
        expect(res.success).toBe(true);
      });

      // Tras recalibrar baseline en login, validateSession debe pasar sin falso clock_rollback
      let valid = false;
      await act(async () => {
        valid = await ctx.validateSession({ forceNetwork: true });
      });
      expect(valid).toBe(true);
      expect(ctx.advisor).not.toBeNull();
    });

    it('persiste accessExpiresAt y lo aplica incluso si la app se reinicia sin internet', async () => {
      const futureCutoff = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
      const pastCutoff = new Date(Date.now() - 10 * 60 * 1000).toISOString();

      await AsyncStorage.setItem(
        'advisor_session',
        JSON.stringify({
          user: FIXTURES.ADVISOR,
          loginTime: Date.now(),
          lastSeenAt: Date.now(),
          accessExpiresAt: futureCutoff,
          sessionVersion: APP_SESSION_VERSION,
        })
      );

      // Sin red: debe restaurar accessExpiresAt desde disco
      global.fetch = jest.fn(() => Promise.reject(new Error('Offline'))) as jest.Mock;
      root = await mountProvider();
      await act(async () => {
        jest.runAllTimers();
      });
      expect(ctx.accessExpiresAt).toBe(futureCutoff);

      // Reiniciar con un cutoff ya vencido en disco: debe purgar y bloquear arranque
      root.unmount();
      await AsyncStorage.setItem(
        'advisor_session',
        JSON.stringify({
          user: FIXTURES.ADVISOR,
          loginTime: Date.now(),
          lastSeenAt: Date.now(),
          accessExpiresAt: pastCutoff,
          sessionVersion: APP_SESSION_VERSION,
        })
      );
      root = await mountProvider();
      await act(async () => {
        jest.runAllTimers();
      });
      expect(ctx.advisor).toBeNull();
    });
  });

  describe('3. Purga diferenciada en logout/revocación y aislamiento entre cuentas', () => {
    it('revocación (404 en access-status) purga clientes_db, clientes_archive_db, draft, logs y caché, conservando device_tokens', async () => {
      const { Logger } = require('../../utils/logger');
      const token64 = 'a'.repeat(64);
      await AsyncStorage.setItem(
        DEVICE_TOKENS_STORAGE_KEY,
        JSON.stringify({ 'test@vigvita.com': token64 })
      );
      await AsyncStorage.setItem(
        'advisor_session',
        JSON.stringify(FIXTURES.SESSION())
      );
      await AsyncStorage.setItem('clientes_db', JSON.stringify([FIXTURES.PENDING_CLIENT()]));
      await AsyncStorage.setItem('clientes_archive_db', JSON.stringify([FIXTURES.SAVED_CLIENT()]));
      await AsyncStorage.setItem('draft_prospect_v1', JSON.stringify({ nombreCliente: 'Borrador Sensible' }));
      await AsyncStorage.setItem('advisors_directory_cache', JSON.stringify({ Asesor: 'uuid-1' }));

      global.fetch = jest.fn(async (url: string) => {
        if (url.includes('/api/me/access-status')) {
          return {
            ok: false,
            status: 404,
            headers: new Map([['content-type', 'text/plain']]),
            text: async () => 'Not Found',
          };
        }
        return { ok: true, status: 200, json: async () => ({ status: 'success' }) };
      }) as jest.Mock;

      root = await mountProvider();
      await act(async () => {
        jest.runAllTimers();
      });

      expect(ctx.advisor).toBeNull();
      expect(ctx.listaClientes).toEqual([]);
      expect(ctx.nombreCliente).toBe('');
      expect(await AsyncStorage.getItem('advisor_session')).toBeNull();
      expect(await AsyncStorage.getItem('clientes_db')).toBeNull();
      expect(await AsyncStorage.getItem('clientes_archive_db')).toBeNull();
      expect(await AsyncStorage.getItem('draft_prospect_v1')).toBeNull();
      expect(await AsyncStorage.getItem('advisors_directory_cache')).toBeNull();
      expect(Logger.clearLogs).toHaveBeenCalled();
      // device_token v19 preservado para trazabilidad del administrador
      expect(await AsyncStorage.getItem(DEVICE_TOKENS_STORAGE_KEY)).toContain(token64);
    });

    it('logout manual aísla pendientes por cuenta (otro usuario no los ve) y 403 en re-login los purga inmediatamente', async () => {
      let loginStatusForA = 200;
      global.fetch = jest.fn(async (url: string, opts?: any) => {
        if (url.includes('/api/login')) {
          const body = JSON.parse(opts.body);
          if (body.email === 'a@vigvita.com' && loginStatusForA === 403) {
            return {
              ok: false,
              status: 403,
              json: async () => ({ error: 'employment_period_ended' }),
            };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({
              token: `tok-${body.email}`,
              name: body.email,
              redirect: '/advisor/home',
              training: false,
              is_leader: false,
            }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ access_expires_at: null, profiles: [], status: 'success' }) };
      }) as jest.Mock;

      root = await mountProvider();
      await act(async () => {
        await ctx.login('a@vigvita.com', 'pass');
      });

      // Pasar a offline y guardar un prospecto pendiente para Usuario A
      act(() => {
        ctx.toggleOnlineSimulation();
        ctx.setNombreCliente('Cliente Offline de A');
      });
      await act(async () => {
        await ctx.guardarProspecto();
      });
      expect(ctx.listaClientes).toHaveLength(1);

      // Logout manual: limpia clientes_db y RAM, aísla pendiente bajo la cuenta de A
      await act(async () => {
        await ctx.logout('manual');
      });
      expect(ctx.listaClientes).toEqual([]);
      expect(await AsyncStorage.getItem('clientes_db')).toBeNull();
      const keyA = getPendingClientsKeyForAccount('a@vigvita.com')!;
      expect(await AsyncStorage.getItem(keyA)).toContain('Cliente Offline de A');

      // Volver a online e iniciar sesión como Usuario B: jamás debe ver el cliente de A
      act(() => {
        ctx.toggleOnlineSimulation();
      });
      await act(async () => {
        await ctx.login('b@vigvita.com', 'pass');
      });
      expect(ctx.listaClientes).toEqual([]);
      await act(async () => {
        await ctx.logout('manual');
      });

      // Usuario A ya fue revocado en backend (403): su intento de login purga su stash pendiente
      loginStatusForA = 403;
      let resA: any;
      await act(async () => {
        resA = await ctx.login('a@vigvita.com', 'pass');
      });
      expect(resA.success).toBe(false);
      expect(resA.error).toBe('employment_period_ended');
      expect(await AsyncStorage.getItem(keyA)).toBeNull();
    });

    it('guardarProspecto NO registra PII ni objetoCompletoGuardado en Logger.info', async () => {
      const { Logger } = require('../../utils/logger');
      root = await mountProvider();
      await act(async () => {
        await ctx.bypassLoginForDev('asesor');
      });
      (Logger.info as jest.Mock).mockClear();

      act(() => {
        ctx.setNombreCliente('Prospecto Confidencial');
        ctx.updatePerfil('telefono', '5599887766');
        ctx.updateIngreso('titular', '125000');
      });
      await act(async () => {
        await ctx.guardarProspecto();
      });

      const loggedDump = JSON.stringify((Logger.info as jest.Mock).mock.calls);
      expect(loggedDump).not.toContain('objetoCompletoGuardado');
      expect(loggedDump).not.toContain('5599887766');
      expect(loggedDump).not.toContain('125000');
      expect(loggedDump).not.toContain('Prospecto Confidencial');
    });

    it('Sincronizar y Salir: forceSync seguido de logout manual NO re-guarda ADNs ya sincronizados en clientes_pending_<hash>', async () => {
      const serverUuid = '11111111-2222-4333-8444-555555555555';
      await AsyncStorage.setItem('advisor_session', JSON.stringify(FIXTURES.SESSION()));
      const pending = FIXTURES.PENDING_CLIENT({ nombre: 'Cliente Sincronizar Y Salir' });
      await AsyncStorage.setItem('clientes_db', JSON.stringify([pending]));

      global.fetch = jest.fn(async (url: string, opts?: any): Promise<any> => {
        if (url.includes('/api/me/access-status')) {
          return { ok: true, status: 200, json: async () => ({ access_expires_at: null }) };
        }
        if (url.includes('/api/profiles/new') && opts?.method === 'POST') {
          return { ok: true, status: 201, json: async () => ({ data: [serverUuid] }) };
        }
        if (url.includes(`/api/profiles/${serverUuid}`)) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              id: serverUuid,
              client_name: pending.nombre,
              data: { priority_levels: [{ id: 'jub' }, { id: 'aho' }, { id: 'edu' }, { id: 'pro' }], referrals: [], children: [] },
            }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ profiles: [], status: 'success' }) };
      }) as jest.Mock;

      root = await mountProvider();
      await act(async () => {
        jest.runAllTimers();
      });

      // Ejecutar flujo exacto de "Sincronizar y Salir"
      await act(async () => {
        const res = await ctx.forceSync(undefined, true);
        expect(res).toContain('Sincronización exitosa');
        await ctx.logout('manual');
      });

      const key = getPendingClientsKeyForAccount(FIXTURES.ADVISOR.email)!;
      expect(await AsyncStorage.getItem('clientes_db')).toBeNull();
      expect(await AsyncStorage.getItem(key)).toBeNull();
    });
  });

  describe('4. Revocación uniforme en cargarProspecto y puente IPC de Tauri', () => {
    it('cargarProspecto desambigua 404 contra /api/me/access-status y cierra sesión si fue revocada', async () => {
      let accessStatus = 200;
      await AsyncStorage.setItem('advisor_session', JSON.stringify(FIXTURES.SESSION()));

      global.fetch = jest.fn(async (url: string): Promise<any> => {
        if (url.includes('/api/me/access-status')) {
          return {
            ok: accessStatus === 200,
            status: accessStatus,
            headers: new Map([['content-type', accessStatus === 200 ? 'application/json' : 'text/plain']]),
            json: async () => ({ access_expires_at: null }),
            text: async (): Promise<string> => (accessStatus === 200 ? '{"access_expires_at":null}' : 'Not Found'),
          };
        }
        if (url.includes('/api/profiles/uuid-revoked')) {
          return {
            ok: false,
            status: 404,
            headers: new Map([['content-type', 'text/plain']]),
            text: async (): Promise<string> => 'Not Found',
          };
        }
        return { ok: true, status: 200, json: async () => ({ profiles: [], status: 'success' }) };
      }) as jest.Mock;

      root = await mountProvider();
      await act(async () => {
        jest.runAllTimers();
      });
      expect(ctx.advisor).not.toBeNull();

      // Ahora el servidor revoca la sesión justo antes de abrir un perfil
      accessStatus = 404;
      await act(async () => {
        await ctx.cargarProspecto({
          id: 'uuid-revoked',
          serverId: 'uuid-revoked',
          nombre: 'Perfil',
          fechaCreacion: '01/01/2026',
          sincronizado: true,
          data: {},
        });
      });

      expect(ctx.advisor).toBeNull();
    });

    it('secureBridge delega automáticamente a comandos IPC de Tauri cuando window.__TAURI_INTERNALS__ está presente', async () => {
      const origOS = Platform.OS;
      const origWindow = (global as any).window;
      const nativeStore: Record<string, string> = {};
      const invokeMock = jest.fn(async (cmd: string, args?: any) => {
        if (cmd === 'secure_set') {
          nativeStore[args.key] = args.value;
          return undefined;
        }
        if (cmd === 'secure_get') {
          return nativeStore[args.key] ?? null;
        }
        if (cmd === 'secure_delete') {
          delete nativeStore[args.key];
          return undefined;
        }
        if (cmd === 'check_session_online') {
          return { status: 200, access_expires_at: null, server_time_ms: Date.now() };
        }
        if (cmd === 'wipe_all_local_data') {
          return undefined;
        }
        throw new Error(`Unknown cmd: ${cmd}`);
      });

      Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true, writable: true });
      Object.defineProperty(global, 'window', {
        value: {
          ...(origWindow || {}),
          __TAURI_INTERNALS__: { invoke: invokeMock },
          sessionStorage: { clear: jest.fn() },
        },
        configurable: true,
        writable: true,
      });

      try {
        await secureStorage.setItem('advisor_session', '{"secret":true}');
        expect(invokeMock).toHaveBeenCalledWith('secure_set', {
          key: 'advisor_session',
          value: '{"secret":true}',
        });

        const readBack = await secureStorage.getItem('advisor_session');
        expect(readBack).toBe('{"secret":true}');

        const tauriSession = await verifySessionWithTauri('tok-123');
        expect(tauriSession?.status).toBe(200);
        expect(invokeMock).toHaveBeenCalledWith('check_session_online', { token: 'tok-123' });

        await wipeNativeStorage({ preserveDeviceTokens: true });
        expect(invokeMock).toHaveBeenCalledWith('wipe_all_local_data', {
          preserveDeviceTokens: true,
        });

        await secureStorage.removeItem('advisor_session');
        expect(await secureStorage.getItem('advisor_session')).toBeNull();
      } finally {
        Object.defineProperty(Platform, 'OS', { value: origOS, configurable: true, writable: true });
        if (origWindow === undefined) {
          delete (global as any).window;
        } else {
          Object.defineProperty(global, 'window', { value: origWindow, configurable: true, writable: true });
        }
      }
    });

    it('API v20 — sincroniza y limpia token del updater Tauri solo post-login para los 5 roles permitidos (y nunca en DEV-MODE, roles web, revocación ni fuera de Tauri)', async () => {
      const origOS = Platform.OS;
      const origWindow = (global as any).window;
      const invokeMock = jest.fn(async (cmd: string) => {
        if (cmd === 'set_updater_session' || cmd === 'clear_updater_session' || cmd === 'wipe_all_local_data') {
          return undefined;
        }
        throw new Error(`Unsupported cmd: ${cmd}`);
      });

      // 0. Fuera de Tauri (iOS/Android/web puro): no-op seguro sin invocar IPC
      Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true, writable: true });
      expect(await syncUpdaterSessionWithTauri({ token: 'tok', currentVersion: '1.3.17' })).toBe(false);
      expect(await clearUpdaterSessionWithTauri()).toBe(false);

      Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true, writable: true });
      Object.defineProperty(global, 'window', {
        value: {
          ...(origWindow || {}),
          __TAURI_INTERNALS__: { invoke: invokeMock },
          sessionStorage: { clear: jest.fn() },
        },
        configurable: true,
        writable: true,
      });

      let mockLoginStatus = 200;
      let mockAccessStatus = 200;
      let mockReportStatus = 201;
      let mockRedirect = '/advisor/home';
      let mockTraining = false;
      let mockLeader = false;
      const calledUrls: string[] = [];

      global.fetch = jest.fn(async (url: string): Promise<any> => {
        calledUrls.push(url);
        if (url.includes('/api/login')) {
          if (mockLoginStatus === 403) {
            return {
              ok: false,
              status: 403,
              json: async () => ({ error: 'employment_period_ended' }),
            };
          }
          return {
            ok: true,
            status: 200,
            headers: new Map([['date', new Date().toUTCString()]]),
            json: async () => ({
              token: `tok-${mockRedirect}`,
              name: 'Usuario v20',
              redirect: mockRedirect,
              training: mockTraining,
              is_leader: mockLeader,
            }),
          };
        }
        if (url.includes('/api/me/access-status')) {
          return {
            ok: mockAccessStatus === 200,
            status: mockAccessStatus,
            headers: new Map([
              ['date', new Date().toUTCString()],
              ['content-type', mockAccessStatus === 200 ? 'application/json' : 'text/plain'],
            ]),
            json: async () => ({ access_expires_at: null }),
            text: async () => (mockAccessStatus === 200 ? '{"access_expires_at":null}' : 'Not Found'),
          };
        }
        if (url.includes('/api/app-reports')) {
          return {
            ok: mockReportStatus === 201,
            status: mockReportStatus,
            headers: new Map([['content-type', mockReportStatus === 201 ? 'application/json' : 'text/plain']]),
            json: async () => ({ status: 'success' }),
            text: async () => (mockReportStatus === 201 ? '{"status":"success"}' : 'Not Found'),
          };
        }
        return {
          ok: true,
          status: 200,
          headers: new Map([['date', new Date().toUTCString()]]),
          json: async () => ({ access_expires_at: null, profiles: [], advisors: [], status: 'success' }),
        };
      }) as jest.Mock;

      try {
        // Helpers directos de secureBridge: validan token sin saltos/espacios y normalizan versión sin 'v'
        expect(await syncUpdaterSessionWithTauri({ token: 'bad\r\nX-Header: 1', currentVersion: '1.3.17' })).toBe(false);
        expect(await syncUpdaterSessionWithTauri({ token: 'direct-tok', currentVersion: 'v1.3.17' })).toBe(true);
        expect(invokeMock).toHaveBeenCalledWith('set_updater_session', {
          token: 'direct-tok',
          currentVersion: '1.3.17',
        });
        expect(await clearUpdaterSessionWithTauri()).toBe(true);
        expect(invokeMock).toHaveBeenCalledWith('clear_updater_session', undefined);

        // 1. Arranque sin sesión -> limpia updater
        invokeMock.mockClear();
        root = await mountProvider();
        await act(async () => {
          jest.runAllTimers();
        });
        expect(invokeMock).toHaveBeenCalledWith('clear_updater_session', undefined);
        expect(invokeMock).not.toHaveBeenCalledWith('set_updater_session', expect.anything());

        // 2. Los 5 roles permitidos por API v20 reciben set_updater_session al iniciar sesión
        const allowedRoles = [
          { email: 'admin@vigvita.com', redirect: '/admin/dashboard', training: false, leader: true },
          { email: 'lider@vigvita.com', redirect: '/teamleader/home', training: false, leader: true },
          { email: 'asesor@vigvita.com', redirect: '/advisor/home', training: false, leader: false },
          { email: 'trainee@vigvita.com', redirect: '/trainee/calendar', training: true, leader: false },
          { email: 'trainer@vigvita.com', redirect: '/training/home', training: true, leader: false },
        ];
        for (const roleCase of allowedRoles) {
          invokeMock.mockClear();
          mockRedirect = roleCase.redirect;
          mockTraining = roleCase.training;
          mockLeader = roleCase.leader;
          await act(async () => {
            await ctx.login(roleCase.email, 'pass');
          });
          expect(invokeMock).toHaveBeenCalledWith('set_updater_session', {
            token: `tok-${roleCase.redirect}`,
            currentVersion: APP_VERSION,
          });

          invokeMock.mockClear();
          await act(async () => {
            await ctx.logout('manual');
          });
          expect(invokeMock).toHaveBeenCalledWith('clear_updater_session', undefined);
        }

        // 3. Login en DEV-MODE -> limpia updater y jamás envía dev-fake-token
        invokeMock.mockClear();
        await act(async () => {
          await ctx.bypassLoginForDev('admin');
        });
        expect(invokeMock).toHaveBeenCalledWith('clear_updater_session', undefined);
        expect(invokeMock).not.toHaveBeenCalledWith('set_updater_session', expect.anything());
        await act(async () => {
          await ctx.logout('manual');
        });

        // 4. Login 403 (periodo vencido) -> limpia updater
        invokeMock.mockClear();
        mockLoginStatus = 403;
        await act(async () => {
          await ctx.login('revoked@vigvita.com', 'pass');
        });
        expect(invokeMock).toHaveBeenCalledWith('clear_updater_session', undefined);
        expect(invokeMock).not.toHaveBeenCalledWith('set_updater_session', expect.anything());
        mockLoginStatus = 200;

        // 5. Rol exclusivo web (/hr/dashboard) -> NO envía token al updater, lo limpia
        invokeMock.mockClear();
        mockRedirect = '/hr/dashboard';
        mockTraining = false;
        mockLeader = false;
        await act(async () => {
          await ctx.login('rh@vigvita.com', 'pass');
        });
        expect(invokeMock).not.toHaveBeenCalledWith('set_updater_session', expect.anything());
        expect(invokeMock).toHaveBeenCalledWith('clear_updater_session', undefined);
        await act(async () => {
          await ctx.logout('manual');
        });

        // 6. Si /api/app-reports revela role_not_allowed (404 + 200 en access-status), limpia updater
        invokeMock.mockClear();
        mockRedirect = '/custom-web-only/home';
        mockTraining = false;
        mockLeader = false;
        mockReportStatus = 404;
        mockAccessStatus = 200;
        await act(async () => {
          await ctx.login('custom@vigvita.com', 'pass');
        });
        invokeMock.mockClear();
        await act(async () => {
          const rep = await ctx.sendAppReport('test');
          expect(rep.code).toBe('role_not_allowed');
        });
        expect(invokeMock).toHaveBeenCalledWith('clear_updater_session', undefined);

        // 7. Revocación en vivo (404 en /api/me/access-status) -> limpia updater
        invokeMock.mockClear();
        mockAccessStatus = 404;
        await act(async () => {
          await ctx.validateSession({ forceNetwork: true });
        });
        expect(invokeMock).toHaveBeenCalledWith('clear_updater_session', undefined);

        // 8. Cold boot con sesión válida en disco -> restaura updater; expirada (>24h) -> limpia updater
        root.unmount();
        mockAccessStatus = 200;
        const localforage = require('localforage');
        const freshNow = Date.now();
        await localforage.setItem(
          'advisor_session',
          JSON.stringify({
            user: FIXTURES.ADVISOR,
            loginTime: freshNow,
            lastSeenAt: freshNow,
            sessionVersion: APP_SESSION_VERSION,
          })
        );
        invokeMock.mockClear();
        root = await mountProvider();
        await act(async () => {
          jest.runAllTimers();
        });
        expect(invokeMock).toHaveBeenCalledWith('set_updater_session', {
          token: FIXTURES.ADVISOR.token,
          currentVersion: APP_VERSION,
        });

        root.unmount();
        const expiredTime = Date.now() - (MAX_OFFLINE_MS + 60 * 60 * 1000);
        await localforage.setItem(
          'advisor_session',
          JSON.stringify({
            user: FIXTURES.ADVISOR,
            loginTime: expiredTime,
            lastSeenAt: expiredTime,
            sessionVersion: APP_SESSION_VERSION,
          })
        );
        invokeMock.mockClear();
        root = await mountProvider();
        await act(async () => {
          jest.runAllTimers();
        });
        expect(invokeMock).toHaveBeenCalledWith('clear_updater_session', undefined);
        expect(invokeMock).not.toHaveBeenCalledWith('set_updater_session', expect.anything());

        // 9. Jamás se invoca el endpoint obsoleto /app/d/u.json ni se envía ?t= en ninguna URL
        expect(calledUrls.some((u) => u.includes('/app/d/u.json') || /[?&]t=/.test(u))).toBe(false);
      } finally {
        Object.defineProperty(Platform, 'OS', { value: origOS, configurable: true, writable: true });
        if (origWindow === undefined) {
          delete (global as any).window;
        } else {
          Object.defineProperty(global, 'window', { value: origWindow, configurable: true, writable: true });
        }
      }
    });
  });
});
