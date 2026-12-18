/**
 * Integration Test: Team Leader Operations & Assignment
 * 
 * Tests leader verification, team fetching from /api/team,
 * selecting team members, and attaching assigned advisors to clients and sync payloads.
 */
import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { FinancialProvider, useFinancialData, APP_SESSION_VERSION } from '../../context/FinancialContext';

describe('Team Leader Operations', () => {
  let ctx: ReturnType<typeof useFinancialData>;
  let originalFetch: typeof global.fetch;

  const TestConsumer = () => {
    ctx = useFinancialData();
    return null;
  };

  beforeEach(() => {
    originalFetch = global.fetch;
    global.__clearTestStorage?.();
    jest.clearAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('Verifica líder en DEV-MODE y puebla equipoLider simulado', async () => {
    let root: any;
    await act(async () => {
      root = renderer.create(
        <FinancialProvider>
          <TestConsumer />
        </FinancialProvider>
      );
    });

    await act(async () => {
      await ctx.bypassLoginForDev('lider');
    });

    expect(ctx.isLider).toBe(true);
    expect(ctx.equipoLider.length).toBeGreaterThan(0);
    expect(ctx.equipoLider[0].nombre).toContain('Mock Asesor Dev');

    root.unmount();
  });

  it('Obtiene asesores elegibles vía GET /api/profile-advisors (API v16) cuando es líder/SuperAdmin', async () => {
    const mockAdvisors = [
      { id: '11111111-1111-4111-8111-111111111111', name: 'Carlos Slim' },
      { id: '22222222-2222-4222-8222-222222222222', name: 'Laura Martínez' },
    ];

    const requestedUrls: string[] = [];
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      requestedUrls.push(url);
      if (url.includes('/api/login')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            token: 'real-leader-token',
            is_leader: true,
            name: 'Líder General',
          }),
        };
      }
      if (url.includes('/api/profile-advisors')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({ advisors: mockAdvisors }),
        };
      }
      return {
        status: 200,
        ok: true,
        json: async () => ({ access_expires_at: null, profiles: [] }),
      };
    });

    let root: any;
    await act(async () => {
      root = renderer.create(
        <FinancialProvider>
          <TestConsumer />
        </FinancialProvider>
      );
    });

    // Simulamos login de líder vía ctx.login
    await act(async () => {
      await ctx.login('leader@vigvita.com', 'password123');
    });

    await act(async () => {
      await ctx.verificarLider();
    });

    expect(requestedUrls.some((u) => u.includes('/api/profile-advisors'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('/api/team'))).toBe(false);
    expect(ctx.isLider).toBe(true);
    expect(ctx.equipoLider).toHaveLength(2);
    expect(ctx.equipoLider[0]).toEqual({ id: '11111111-1111-4111-8111-111111111111', nombre: 'Carlos Slim' });
    expect(ctx.equipoLider[1]).toEqual({ id: '22222222-2222-4222-8222-222222222222', nombre: 'Laura Martínez' });

    root.unmount();
  });

  it('Fallo transitorio (500) en /api/profile-advisors conserva la lista de asesores ya cargada', async () => {
    let failAdvisors = false;
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (url.includes('/api/login')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({ token: 'superadmin-token', is_leader: true, name: 'SuperAdmin' }),
        };
      }
      if (url.includes('/api/profile-advisors')) {
        if (failAdvisors) {
          return { status: 500, ok: false, text: async () => 'Internal server error' };
        }
        return {
          status: 200,
          ok: true,
          json: async () => ({
            advisors: [{ id: '33333333-3333-4333-8333-333333333333', name: 'Asesor Activo' }],
          }),
        };
      }
      return { status: 200, ok: true, json: async () => ({ access_expires_at: null, profiles: [] }) };
    });

    let root: any;
    await act(async () => {
      root = renderer.create(
        <FinancialProvider>
          <TestConsumer />
        </FinancialProvider>
      );
    });

    await act(async () => {
      await ctx.login('admin@vigvita.com', 'password123');
    });
    await act(async () => {
      await ctx.verificarLider();
    });
    expect(ctx.equipoLider).toHaveLength(1);

    failAdvisors = true;
    await act(async () => {
      await ctx.verificarLider();
    });
    expect(ctx.equipoLider).toHaveLength(1);
    expect(ctx.equipoLider[0].nombre).toBe('Asesor Activo');

    root.unmount();
  });

  it('Advisor_Trainee nunca llama a /api/profile-advisors', async () => {
    const requestedUrls: string[] = [];
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      requestedUrls.push(url);
      if (url.includes('/api/login')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            token: 'train-token',
            redirect: '/trainee/calendar',
            training: true,
            name: 'Trainee',
          }),
        };
      }
      return { status: 200, ok: true, json: async () => ({ access_expires_at: null }) };
    });

    let root: any;
    await act(async () => {
      root = renderer.create(
        <FinancialProvider>
          <TestConsumer />
        </FinancialProvider>
      );
    });

    await act(async () => {
      await ctx.login('trainee@vigvita.com', 'password123');
    });
    await act(async () => {
      await ctx.verificarLider();
    });

    expect(requestedUrls.some((u) => u.includes('/api/profile-advisors'))).toBe(false);
    expect(requestedUrls.some((u) => u.includes('/api/team'))).toBe(false);
    expect(ctx.isLider).toBe(false);
    expect(ctx.equipoLider).toEqual([]);

    root.unmount();
  });

  it('API v17 — Rol Training (redirect /training/home) nunca llama a /api/profile-advisors ni /api/team', async () => {
    const requestedUrls: string[] = [];
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      requestedUrls.push(url);
      if (url.includes('/api/login')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            token: 'training-team-token',
            redirect: '/training/home',
            training: true,
            name: 'Equipo Capacitación',
          }),
        };
      }
      return { status: 200, ok: true, json: async () => ({ access_expires_at: null }) };
    });

    let root: any;
    await act(async () => {
      root = renderer.create(
        <FinancialProvider>
          <TestConsumer />
        </FinancialProvider>
      );
    });

    await act(async () => {
      await ctx.login('training@vigvita.com', 'password123');
    });
    await act(async () => {
      await ctx.verificarLider();
    });

    expect(requestedUrls.some((u) => u.includes('/api/profile-advisors'))).toBe(false);
    expect(requestedUrls.some((u) => u.includes('/api/team'))).toBe(false);
    expect(ctx.isLider).toBe(false);
    expect(ctx.isAdmin).toBe(false);
    expect(ctx.equipoLider).toEqual([]);

    root.unmount();
  });

  it('Asesor regular NO tiene acceso a líder ni equipoLider', async () => {
    let root: any;
    await act(async () => {
      root = renderer.create(
        <FinancialProvider>
          <TestConsumer />
        </FinancialProvider>
      );
    });

    await act(async () => {
      await ctx.bypassLoginForDev('asesor');
    });

    expect(ctx.isLider).toBe(false);
    expect(ctx.equipoLider).toEqual([]);

    root.unmount();
  });

  it('Permite al líder asignar un asesor global y asociarlo al prospecto guardado', async () => {
    let root: any;
    await act(async () => {
      root = renderer.create(
        <FinancialProvider>
          <TestConsumer />
        </FinancialProvider>
      );
    });

    await act(async () => {
      await ctx.bypassLoginForDev('lider');
    });

    const asesorAsignado = { id: 'adv-101', nombre: 'Laura Martínez' };
    act(() => {
      ctx.setAsesorSeleccionadoGlobal(asesorAsignado);
      ctx.setNombreCliente('Prospecto Asignado Por Líder');
    });

    await act(async () => {
      await ctx.guardarProspecto();
    });

    expect(ctx.listaClientes.length).toBe(1);
    expect(ctx.listaClientes[0].asesorAsignado).toEqual(asesorAsignado);

    root.unmount();
  });

  it('Excepción SuperAdmin v16: preserva advisor_id desde caché local al re-guardar ADN de asesor cuyo acceso ya expiró', async () => {
    const expiredAdvisorUuid = '12345678-1234-4123-8123-123456789012';
    const profileUuid = 'aaaaaaaa-1111-4222-8333-bbbbbbbbbbbb';
    const mockStorage = require('@react-native-async-storage/async-storage');

    // Simular que previamente el SuperAdmin ya vio ese ADN guardado con ese advisor_id
    await mockStorage.setItem(
      'adn_advisor_map',
      JSON.stringify({
        [profileUuid]: { id: expiredAdvisorUuid, nombre: 'Asesor Expirado' },
      })
    );

    let capturedPostPayload: any = null;
    (global.fetch as jest.Mock).mockImplementation(async (url: string, opts?: any) => {
      if (url.includes('/api/login')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({ token: 'superadmin-tok', is_leader: true, name: 'SuperAdmin' }),
        };
      }
      if (url.includes('/api/profile-advisors')) {
        // El asesor expirado YA NO aparece en /api/profile-advisors
        return { status: 200, ok: true, json: async () => ({ advisors: [] }) };
      }
      if (url.includes('/api/profiles') && !url.includes('/api/profiles/') && (!opts?.method || opts.method === 'GET')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            profiles: [
              {
                id: profileUuid,
                client_name: 'Cliente Histórico',
                status: 'pending',
                created_at: '2026-04-22T00:00:00Z',
                relationship: { created_for: 'Asesor Expirado' },
              },
            ],
          }),
        };
      }
      if (url.includes(`/api/profiles/${profileUuid}`) && opts?.method === 'GET') {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            id: profileUuid,
            client_name: 'Cliente Histórico',
            status: 'pending',
            data: { profile: { phone: '5550001111' } },
          }),
        };
      }
      if (opts?.method === 'POST' && url.includes('/api/profiles/new')) {
        capturedPostPayload = JSON.parse(opts.body);
        return { status: 201, ok: true, json: async () => ({ data: [] }) };
      }
      return { status: 200, ok: true, json: async () => ({ access_expires_at: null }) };
    });

    let root: any;
    await act(async () => {
      root = renderer.create(
        <FinancialProvider>
          <TestConsumer />
        </FinancialProvider>
      );
    });

    await act(async () => {
      await ctx.login('superadmin@vigvita.com', 'password123');
    });
    await act(async () => {
      await ctx.fetchSincronizadosNube();
    });

    const cloudProfile = ctx.listaNube.find((c) => c.serverId === profileUuid);
    expect(cloudProfile).toBeDefined();
    expect(cloudProfile?.asesorAsignado?.id).toBe(expiredAdvisorUuid);

    await act(async () => {
      await ctx.cargarProspecto(cloudProfile!);
    });
    await act(async () => {
      await ctx.guardarProspecto();
    });

    expect(capturedPostPayload).toBeDefined();
    expect(capturedPostPayload.clients[0].id).toBe(profileUuid);
    expect(capturedPostPayload.clients[0].advisor_id).toBe(expiredAdvisorUuid);

    root.unmount();
  });

  it('actualizarAsesorProspecto permite reasignar o quitar asesor en ADN local pendiente y sincroniza', async () => {
    const oldAdvisor = { id: 'aaaaaaaa-1111-4111-8111-111111111111', nombre: 'Asesor Bloqueado' };
    const newAdvisor = { id: 'bbbbbbbb-2222-4222-8222-222222222222', nombre: 'Asesor Válido' };
    const sentPayloads: any[] = [];

    (global.fetch as jest.Mock).mockImplementation(async (url: string, opts?: any) => {
      if (url.includes('/api/login')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({ token: 'leader-tok', is_leader: true, name: 'Líder' }),
        };
      }
      if (url.includes('/api/profile-advisors')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({ advisors: [{ id: newAdvisor.id, name: newAdvisor.nombre }] }),
        };
      }
      if (opts?.method === 'POST' && url.includes('/api/profiles/new')) {
        const parsed = JSON.parse(opts.body);
        sentPayloads.push(parsed);
        const aid = parsed.clients[0].advisor_id;
        if (aid === oldAdvisor.id) {
          return {
            status: 403,
            ok: false,
            headers: new Map([['content-type', 'application/json']]),
            text: async () => JSON.stringify({ error: 'not_authorized_for_advisor' }),
            json: async () => ({ error: 'not_authorized_for_advisor' }),
          };
        }
        return {
          status: 201,
          ok: true,
          json: async () => ({ data: ['cccccccc-3333-4333-8333-333333333333'] }),
        };
      }
      if (url.includes('cccccccc-3333-4333-8333-333333333333')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({ data: { profile: { phone: '' }, priority_levels: [{}, {}, {}, {}], referrals: [], children: [] } }),
        };
      }
      return { status: 200, ok: true, json: async () => ({ profiles: [], access_expires_at: null }) };
    });

    let root: any;
    await act(async () => {
      root = renderer.create(
        <FinancialProvider>
          <TestConsumer />
        </FinancialProvider>
      );
    });

    await act(async () => {
      await ctx.login('lider@vigvita.com', 'pass');
    });

    act(() => {
      ctx.setAsesorSeleccionadoGlobal(oldAdvisor);
      ctx.setNombreCliente('ADN Atascado');
    });
    await act(async () => {
      await ctx.guardarProspecto();
    });

    // Falló con 403 → sigue en local sin sincronizar
    const stuck = ctx.listaClientes.find((c) => c.nombre === 'ADN Atascado');
    expect(stuck).toBeDefined();
    expect(stuck?.sincronizado).toBe(false);

    // Ahora quitamos el asesor asignado (asignar a sí mismo) → debe re-sincronizar sin advisor_id
    await act(async () => {
      await ctx.actualizarAsesorProspecto(stuck!.id, null);
    });
    await act(async () => { jest.runAllTimers(); });

    const lastPayload = sentPayloads[sentPayloads.length - 1];
    expect(lastPayload.clients[0].advisor_id).toBeUndefined();
    expect(ctx.listaClientes.find((c) => c.nombre === 'ADN Atascado')).toBeUndefined();

    root.unmount();
  });

  it('Re-guardar ADN activo tras Rescue Mode parcial preserva serverId y advisor_id sin crear duplicado (regresión caso Diego)', async () => {
    const gabyUuid = 'b6001976-7a37-11f1-ae78-0ef2cf235309';
    const joseUuid = '4d379d95-da0e-11f1-8708-0ef2cf235309';
    const ricardoServerUuid = '16af8cd8-754e-41f1-8708-0ef2cf235309';
    const mockStorage = require('@react-native-async-storage/async-storage');

    // Estado inicial idéntico al de Diego: Fernando (403) + Ricardo (para Jose Francisco) pendientes en clientes_db
    const fernandoLocal = {
      id: 'local-fernando',
      nombre: 'Fernando Lopez',
      fechaCreacion: '17/11/2026',
      estatusAdquisicion: 'en_espera',
      accompanimentStatus: 'unaccompanied',
      asesorAsignado: { id: gabyUuid, nombre: 'GABRIELA GISELLE VELEZ LUNA' },
      sincronizado: false,
      data: { perfil: { telefono: '5511111111', dependientes: [] } },
    };
    const ricardoLocal = {
      id: 'local-ricardo-2',
      nombre: 'Ricardo Ortiz',
      fechaCreacion: '19/11/2026',
      estatusAdquisicion: 'en_espera',
      accompanimentStatus: 'observation',
      asesorAsignado: { id: joseUuid, nombre: 'JOSE FRANCISCO GONZALEZ POZOS' },
      sincronizado: false,
      data: { perfil: { telefono: '5522222222', dependientes: [] }, notas: 'Versión 1' },
    };

    await mockStorage.setItem('clientes_db', JSON.stringify([fernandoLocal, ricardoLocal]));

    const ricardoPosts: any[] = [];
    (global.fetch as jest.Mock).mockImplementation(async (url: string, opts?: any) => {
      if (url.includes('/api/login')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({ token: 'diego-token', is_leader: true, name: 'Diego Dominguez' }),
        };
      }
      if (url.includes('/api/profile-advisors')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({ advisors: [{ id: joseUuid, name: 'JOSE FRANCISCO GONZALEZ POZOS' }] }),
        };
      }
      if (opts?.method === 'POST' && url.includes('/api/profiles/new')) {
        const parsed = JSON.parse(opts.body);
        if (parsed.clients.some((c: any) => c.advisor_id === gabyUuid)) {
          return {
            status: 403,
            ok: false,
            headers: new Map([['content-type', 'application/json']]),
            text: async () => JSON.stringify({ error: 'not_authorized_for_advisor' }),
            json: async () => ({ error: 'not_authorized_for_advisor' }),
          };
        }
        const single = parsed.clients[0];
        if (single?.name === 'Ricardo Ortiz') {
          ricardoPosts.push(single);
          // 1ra vez (creación sin id): devuelve ricardoServerUuid; 2da vez (update con id + advisor_id): data=[]
          return {
            status: 201,
            ok: true,
            json: async () => ({ data: single.id ? [] : [ricardoServerUuid] }),
          };
        }
        return { status: 201, ok: true, json: async () => ({ data: [] }) };
      }
      return { status: 200, ok: true, json: async () => ({ profiles: [], access_expires_at: null }) };
    });

    let root: any;
    await act(async () => {
      root = renderer.create(
        <FinancialProvider>
          <TestConsumer />
        </FinancialProvider>
      );
    });

    await act(async () => {
      await ctx.login('diego@vigvita.com', 'pass');
    });
    await act(async () => {
      await ctx.verificarLider();
    });

    // Abrir Ricardo en el formulario (aún con su local ID antes de sincronizar)
    await act(async () => {
      await ctx.cargarProspecto(ricardoLocal as any);
    });
    expect(ctx.currentClientId).toBe('local-ricardo-2');
    expect(ctx.currentServerId).toBeNull();

    // 1. Rescue Mode parcial: Fernando falla 403, Ricardo sube y pasa a listaNube con ricardoServerUuid
    await act(async () => {
      await ctx.forceSync();
    });
    expect(ctx.currentServerId).toBe(ricardoServerUuid);
    expect(ctx.listaNube.some((c) => c.serverId === ricardoServerUuid)).toBe(true);
    expect(ctx.listaClientes.map((c) => c.id)).toEqual(['local-fernando']);

    // 2. Usuario edita y vuelve a presionar "Guardar" con Ricardo aún abierto en el formulario
    act(() => {
      ctx.updateNotas('Versión 2 editada tras rescate');
    });
    await act(async () => {
      await ctx.guardarProspecto();
      await new Promise((r) => setTimeout(r, 80));
    });

    // Debe haber enviado 2 POST individuales para Ricardo: creación + actualización
    expect(ricardoPosts.length).toBeGreaterThanOrEqual(2);
    const resavePayload = ricardoPosts[ricardoPosts.length - 1];
    // CRÍTICO: DEBE preservar TANTO el id del servidor como el advisor_id de Jose Francisco
    expect(resavePayload.id).toBe(ricardoServerUuid);
    expect(resavePayload.advisor_id).toBe(joseUuid);
    expect(resavePayload.data.notes).toBe('Versión 2 editada tras rescate');

    root.unmount();
  });

  it('Regresión v1.3.17 (caso Diego): nuevoAnalisis con asesorAsignado preserva el asesor y envía advisor_id al servidor', async () => {
    const memberUuid = '11111111-2222-4333-8444-555555555555';
    const createdProfileUuid = '99999999-8888-4777-8666-555555555555';
    const member = { id: memberUuid, nombre: 'Asesor De Equipo' };
    const sentPayloads: any[] = [];
    const { Logger } = require('../../utils/logger');

    (global.fetch as jest.Mock).mockImplementation(async (url: string, opts?: any) => {
      if (url.includes('/api/login')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({ token: 'diego-leader-tok', is_leader: true, name: 'Diego Domínguez' }),
        };
      }
      if (url.includes('/api/profile-advisors')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({ advisors: [{ id: memberUuid, name: member.nombre }] }),
        };
      }
      if (opts?.method === 'POST' && url.includes('/api/profiles/new')) {
        const parsed = JSON.parse(opts.body);
        sentPayloads.push(parsed);
        return {
          status: 201,
          ok: true,
          json: async () => ({ data: [createdProfileUuid] }),
        };
      }
      if (url.includes(`/api/profiles/${createdProfileUuid}`) && (!opts?.method || opts.method === 'GET')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            id: createdProfileUuid,
            client_name: 'Prospecto Para Asesor',
            data: { profile: { phone: '5512345678' }, priority_levels: [{}, {}, {}, {}], referrals: [], children: [] },
          }),
        };
      }
      if (url.includes('/api/profiles') && (!opts?.method || opts.method === 'GET')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            profiles: sentPayloads.length > 0 ? [
              {
                id: createdProfileUuid,
                client_name: 'Prospecto Para Asesor',
                status: 'pending',
                accompaniment_status: 'observation',
                created_at: '2026-12-18T10:00:00Z',
                relationship: { created_for: member.nombre },
              },
            ] : [],
          }),
        };
      }
      return { status: 200, ok: true, json: async () => ({ access_expires_at: null }) };
    });

    let root: any;
    await act(async () => {
      root = renderer.create(
        <FinancialProvider>
          <TestConsumer />
        </FinancialProvider>
      );
    });

    await act(async () => {
      await ctx.login('diego@vigvita.com', 'password123');
    });
    await act(async () => {
      await ctx.verificarLider();
    });

    // Simular un prospecto previo YA cargado desde la nube (con currentClientId y currentServerId activos)
    // para confirmar que el reset atómico limpia todo (incluido serverId) EXCEPTO el asesor destino
    await act(async () => {
      await ctx.cargarProspecto({
        id: 'aaaaaaaa-0000-4000-8000-000000000001',
        serverId: 'aaaaaaaa-0000-4000-8000-000000000001',
        nombre: 'Prospecto Previo En Nube',
        fechaCreacion: '10/12/2026',
        sincronizado: true,
        data: { perfil: { telefono: '5500000000', dependientes: [] }, notas: 'Nota vieja' },
      } as any);
    });
    expect(ctx.currentClientId).toBe('aaaaaaaa-0000-4000-8000-000000000001');
    expect(ctx.currentServerId).toBe('aaaaaaaa-0000-4000-8000-000000000001');

    // Iniciar nuevo ADN para un miembro del equipo (flujo atómico)
    await act(async () => {
      ctx.nuevoAnalisis(false, { asesorAsignado: member });
    });

    expect(ctx.nombreCliente).toBe('');
    expect(ctx.notas).toBe('');
    expect(ctx.currentClientId).toBeNull();
    expect(ctx.currentServerId).toBeNull();
    expect(ctx.asesorSeleccionadoGlobal).toEqual(member);

    // Capturar prospecto y guardar (simulando el guardado + nuevoAnalisis(true) del Tablero)
    act(() => {
      ctx.setNombreCliente('Prospecto Para Asesor');
      ctx.updatePerfil('telefono', '5512345678');
    });

    (Logger.info as jest.Mock).mockClear();
    await act(async () => {
      await ctx.guardarProspecto('en_espera', [], 'observation');
      ctx.nuevoAnalisis(true);
      await new Promise((r) => setTimeout(r, 80));
    });

    // 1. El payload enviado al servidor DEBE incluir advisor_id y NO id previo
    expect(sentPayloads.length).toBe(1);
    expect(sentPayloads[0].clients[0].name).toBe('Prospecto Para Asesor');
    expect(sentPayloads[0].clients[0].advisor_id).toBe(memberUuid);
    expect(sentPayloads[0].clients[0].id).toBeUndefined();

    // 2. El registro en listaNube conserva la atribución "hecho para"
    const cloudEntry = ctx.listaNube.find((c) => c.serverId === createdProfileUuid);
    expect(cloudEntry).toBeDefined();
    expect(cloudEntry?.asesorAsignado).toEqual(member);

    // 3. Después del guardado, asesorSeleccionadoGlobal se limpió para no contaminar el siguiente ADN
    expect(ctx.asesorSeleccionadoGlobal).toBeNull();

    // 4. Los logs registran trazabilidad booleana/numérica sin exponer PII
    const logCalls = (Logger.info as jest.Mock).mock.calls;
    const savedLog = logCalls.find((c: any[]) => c[0] === 'Prospecto guardado localmente');
    const syncStartLog = logCalls.find((c: any[]) => c[0] === 'Sincronización iniciada');
    expect(savedLog?.[1]?.conAsesorAsignado).toBe(true);
    expect(syncStartLog?.[1]?.conAdvisorId).toBe(1);
    expect(JSON.stringify(logCalls)).not.toContain('Prospecto Para Asesor');
    expect(JSON.stringify(logCalls)).not.toContain(member.nombre);

    root.unmount();
  });

  it('nuevoAnalisis sin opciones y logout limpian asesorSeleccionadoGlobal; preserveAsesor lo conserva', async () => {
    const member = { id: '22222222-3333-4444-8555-666666666666', nombre: 'Asesor Conservado' };

    let root: any;
    await act(async () => {
      root = renderer.create(
        <FinancialProvider>
          <TestConsumer />
        </FinancialProvider>
      );
    });

    await act(async () => {
      await ctx.bypassLoginForDev('lider');
    });

    // preserveAsesor: true conserva selección previa al limpiar formulario
    act(() => {
      ctx.setAsesorSeleccionadoGlobal(member);
      ctx.setNombreCliente('Algo');
    });
    await act(async () => {
      ctx.nuevoAnalisis(true, { preserveAsesor: true });
    });
    expect(ctx.nombreCliente).toBe('');
    expect(ctx.asesorSeleccionadoGlobal).toEqual(member);

    // nuevoAnalisis() normal (botón "Nuevo") SÍ limpia asesorSeleccionadoGlobal
    await act(async () => {
      ctx.nuevoAnalisis(true);
    });
    expect(ctx.asesorSeleccionadoGlobal).toBeNull();

    // logout() siempre limpia asesorSeleccionadoGlobal
    await act(async () => {
      ctx.nuevoAnalisis(true, { asesorAsignado: member });
    });
    expect(ctx.asesorSeleccionadoGlobal).toEqual(member);
    await act(async () => {
      await ctx.logout();
    });
    expect(ctx.asesorSeleccionadoGlobal).toBeNull();

    root.unmount();
  });

  it('Borrador draft_prospect_v1 preserva asesorSeleccionadoGlobal entre reinicios y descarta serverId huérfano', async () => {
    const mockStorage = require('@react-native-async-storage/async-storage');
    const memberUuid = '33333333-4444-4555-8666-777777777777';
    const orphanServerUuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const member = { id: memberUuid, nombre: 'Asesor Recuperado' };
    const sentPayloads: any[] = [];

    // Simular borrador persistido de un ADN nuevo para otro asesor que además traía un serverId huérfano legacy
    await mockStorage.setItem(
      'advisor_session',
      JSON.stringify({
        user: {
          id: 'ADV-99',
          nombre: 'Líder',
          email: 'lider@vigvita.com',
          token: 'valid-leader-tok',
          isLider: true,
          isAdmin: false,
          training: false,
        },
        loginTime: Date.now(),
        lastSeenAt: Date.now(),
        sessionVersion: APP_SESSION_VERSION,
      })
    );
    await mockStorage.setItem(
      'draft_prospect_v1',
      JSON.stringify({
        currentClientId: null,
        currentServerId: orphanServerUuid,
        asesorSeleccionadoGlobal: member,
        nombreCliente: 'Prospecto En Borrador',
        perfil: { telefono: '5511223344', ocupacion: 'Ingeniero', dependientes: [] },
      })
    );

    (global.fetch as jest.Mock).mockImplementation(async (url: string, opts?: any) => {
      if (url.includes('/api/profile-advisors')) {
        return { status: 200, ok: true, json: async () => ({ advisors: [{ id: memberUuid, name: member.nombre }] }) };
      }
      if (opts?.method === 'POST' && url.includes('/api/profiles/new')) {
        sentPayloads.push(JSON.parse(opts.body));
        return { status: 201, ok: true, json: async () => ({ data: ['dddddddd-1111-4222-8333-444444444444'] }) };
      }
      if (url.includes('/api/profiles/dddddddd-1111-4222-8333-444444444444')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({ data: { profile: { phone: '5511223344' }, priority_levels: [{}, {}, {}, {}], referrals: [], children: [] } }),
        };
      }
      return { status: 200, ok: true, json: async () => ({ profiles: [], access_expires_at: null }) };
    });

    let root: any;
    await act(async () => {
      root = renderer.create(
        <FinancialProvider>
          <TestConsumer />
        </FinancialProvider>
      );
    });

    // Debe haber restaurado el asesor asignado pero DESCARTADO el serverId huérfano (currentClientId === null)
    expect(ctx.currentClientId).toBeNull();
    expect(ctx.currentServerId).toBeNull();
    expect(ctx.asesorSeleccionadoGlobal).toEqual(member);
    expect(ctx.nombreCliente).toBe('Prospecto En Borrador');

    await act(async () => {
      await ctx.guardarProspecto('en_espera', [], 'unaccompanied');
      await new Promise((r) => setTimeout(r, 80));
    });

    expect(sentPayloads.length).toBe(1);
    expect(sentPayloads[0].clients[0].id).toBeUndefined();
    expect(sentPayloads[0].clients[0].advisor_id).toBe(memberUuid);

    root.unmount();
  });
});
