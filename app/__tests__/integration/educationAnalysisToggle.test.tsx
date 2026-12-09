/**
 * Integration & UI Test: Per-Child Education Analysis Toggle
 *
 * Verifies:
 * - UI checkbox in 2-educacion.tsx enables/disables education analysis per child
 * - Summary totals (by exact testID) exclude disabled children and recalculate when re-enabled
 * - Disabled child remains in perfil.dependientes and survives dependent sync edits
 * - End-to-end 7-referidos.tsx PDF export filters disabled children while preserving dependents
 * - Local save/reload, legacy client backward compatibility, and draft_prospect_v1 recovery
 * - Strict API v17 payload: profile.dependents keeps all dependents, children[] sends only enabled children with exact 6 allowed keys & strict JSON types
 * - Read-After-Write executes GET and produces zero discrepancy warnings
 * - Full cloud re-edit cycle (disable -> sync -> reload -> re-enable -> sync -> reload -> disable -> sync)
 * - Edge cases: all disabled, duplicate child names with different ages, edited age in education tab, corrupt/null entries
 */
import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { FinancialProvider, useFinancialData, isHijoAnalisisActivo } from '../../context/FinancialContext';
import EducacionScreen from '../../app/(tabs)/2-educacion';
import ReferidosScreen from '../../app/(tabs)/7-referidos';
import * as pdfGen from '../../utils/pdfGenerator';
import { FIXTURES } from '../setup/testSetup';
import { Logger } from '../../utils/logger';

let ctx: ReturnType<typeof useFinancialData>;
const Extractor = () => {
  ctx = useFinancialData();
  return null;
};

const mountProvider = async (screen: 'none' | 'educacion' | 'referidos' = 'none') => {
  let root: any;
  await act(async () => {
    root = renderer.create(
      <FinancialProvider>
        <Extractor />
        {screen === 'educacion' ? <EducacionScreen /> : null}
        {screen === 'referidos' ? <ReferidosScreen /> : null}
      </FinancialProvider>
    );
  });
  return root;
};

const countOccurrences = (haystack: string, needle: string): number =>
  haystack.split(needle).length - 1;

describe('Per-Child Education Analysis Toggle', () => {
  let root: any;
  let originalFetch: typeof global.fetch;

  beforeEach(async () => {
    originalFetch = global.fetch;
    (global as any).__clearTestStorage?.();
    jest.clearAllMocks();
  });

  afterEach(async () => {
    global.fetch = originalFetch;
    await act(async () => { jest.runAllTimers(); });
    root?.unmount();
    root = null;
  });

  it('UI 2-educacion: deshabilitar un hijo colapsa su vista, actualiza los totales exactos por testID y reactivarlo recalcula', async () => {
    root = await mountProvider('educacion');

    // Agregar dos dependientes hijos: Carlos (24 años, ya graduado) y Sofía (6 años)
    await act(async () => {
      ctx.addDependiente();
    });
    const carlosDepId = ctx.perfil.dependientes[0].id;
    await act(async () => {
      ctx.updateDependiente(carlosDepId, 'nombre', 'Carlos');
      ctx.updateDependiente(carlosDepId, 'parentesco', 'Hijo(a)');
      ctx.updateDependiente(carlosDepId, 'edad', '24');
    });

    const origNow = Date.now;
    Date.now = () => origNow() + 1000;
    try {
      await act(async () => {
        ctx.addDependiente();
      });
    } finally {
      Date.now = origNow;
    }

    const sofiaDepId = ctx.perfil.dependientes[1].id;
    await act(async () => {
      ctx.updateDependiente(sofiaDepId, 'nombre', 'Sofía');
      ctx.updateDependiente(sofiaDepId, 'parentesco', 'Hijo(a)');
      ctx.updateDependiente(sofiaDepId, 'edad', '6');
    });

    expect(ctx.hijos).toHaveLength(2);
    expect(ctx.hijos[0].incluirAnalisis).toBe(true);
    expect(ctx.hijos[1].incluirAnalisis).toBe(true);

    const formatMoney = (amount: number) =>
      amount.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', minimumFractionDigits: 0 });

    const sofiaCosto = ctx.hijos[1].costoProyectado;
    const sofiaAhorro = ctx.hijos[1].ahorroAnual;
    const combinedCosto = ctx.hijos[0].costoProyectado + sofiaCosto;
    const combinedAhorro = ctx.hijos[0].ahorroAnual + sofiaAhorro;
    expect(combinedCosto).toBeGreaterThan(sofiaCosto);

    // Estado inicial: 2 selectores de universidad y totales combinados en el resumen
    expect(countOccurrences(JSON.stringify(root.toJSON()), 'Universidad Destino')).toBe(2);
    expect(root.root.findByProps({ testID: 'summary-costo-total' }).props.children).toBe(formatMoney(combinedCosto));
    expect(root.root.findByProps({ testID: 'summary-ahorro-anual' }).props.children).toBe(formatMoney(combinedAhorro));

    const carlosToggle = root.root.findByProps({ testID: `toggle-analisis-hijo-${carlosDepId}` });
    expect(carlosToggle.props.accessibilityState).toEqual({ checked: true });

    // Desmarcar casilla de Carlos
    await act(async () => {
      carlosToggle.props.onPress();
    });

    // Carlos deshabilitado en contexto, pero sigue como dependiente
    expect(ctx.perfil.dependientes).toHaveLength(2);
    expect(ctx.hijos[0].incluirAnalisis).toBe(false);
    expect(ctx.hijos[1].incluirAnalisis).toBe(true);
    expect(root.root.findByProps({ testID: `toggle-analisis-hijo-${carlosDepId}` }).props.accessibilityState).toEqual({ checked: false });

    const treeAfterDisable = JSON.stringify(root.toJSON());
    expect(countOccurrences(treeAfterDisable, 'Universidad Destino')).toBe(1);
    expect(treeAfterDisable).toContain('Omitido');
    expect(treeAfterDisable).toContain('24 años · ');
    expect(treeAfterDisable).toContain('Permanece como dependiente, sin análisis educativo.');
    expect(treeAfterDisable).toContain('Considerando 1 de 2 hijos');

    // Aserciones directas sobre los nodos del resumen total (sin falsos positivos por el footer de Sofía)
    expect(root.root.findByProps({ testID: 'summary-costo-total' }).props.children).toBe(formatMoney(sofiaCosto));
    expect(root.root.findByProps({ testID: 'summary-ahorro-anual' }).props.children).toBe(formatMoney(sofiaAhorro));

    // Desmarcar también a Sofía -> ambos omitidos -> 0 selectores y resumen en $0
    const sofiaToggle = root.root.findByProps({ testID: `toggle-analisis-hijo-${sofiaDepId}` });
    await act(async () => {
      sofiaToggle.props.onPress();
    });
    const treeAllDisabled = JSON.stringify(root.toJSON());
    expect(countOccurrences(treeAllDisabled, 'Universidad Destino')).toBe(0);
    expect(treeAllDisabled).toContain('Ningún hijo habilitado para análisis educativo');
    expect(root.root.findByProps({ testID: 'summary-costo-total' }).props.children).toBe(formatMoney(0));
    expect(root.root.findByProps({ testID: 'summary-ahorro-anual' }).props.children).toBe(formatMoney(0));

    // Simular un hijo cargado desde la nube omitido (costo en 0) y reactivarlo
    await act(async () => {
      ctx.updateHijoCompleto(0, {
        ...ctx.hijos[0],
        costoProyectado: 0,
        ahorroAnual: 0,
        yearsFaltantes: 0,
        incluirAnalisis: false,
      });
    });

    const carlosToggleAgain = root.root.findByProps({ testID: `toggle-analisis-hijo-${carlosDepId}` });
    await act(async () => {
      carlosToggleAgain.props.onPress();
    });

    // Al reactivarse debe recalcular automáticamente su proyección y actualizar el resumen
    expect(ctx.hijos[0].incluirAnalisis).toBe(true);
    expect(ctx.hijos[0].costoProyectado).toBeGreaterThan(0);
    expect(ctx.hijos[0].ahorroAnual).toBeGreaterThan(0);
    expect(countOccurrences(JSON.stringify(root.toJSON()), 'Universidad Destino')).toBe(1);
    expect(root.root.findByProps({ testID: 'summary-costo-total' }).props.children).toBe(
      formatMoney(ctx.hijos[0].costoProyectado)
    );
  });

  it('7-referidos.tsx: Reporte Cliente y Reporte Asesor envían a generatePDF solo hijos activos y mantienen todos los dependientes', async () => {
    const generateSpy = jest.spyOn(pdfGen, 'generatePDF').mockResolvedValue(undefined);
    jest.useFakeTimers();

    try {
      root = await mountProvider('referidos');
      await act(async () => {
        await ctx.bypassLoginForDev('asesor');
      });

      await act(async () => {
        ctx.setNombreCliente('Cliente PDF');
        ctx.addDependiente();
      });
      const depMayor = ctx.perfil.dependientes[0].id;
      await act(async () => {
        ctx.updateDependiente(depMayor, 'nombre', 'Carlos');
        ctx.updateDependiente(depMayor, 'parentesco', 'Hijo(a)');
        ctx.updateDependiente(depMayor, 'edad', '24');
      });

      const origNow = Date.now;
      Date.now = () => origNow() + 1000;
      try {
        await act(async () => { ctx.addDependiente(); });
      } finally {
        Date.now = origNow;
      }
      const depMenor = ctx.perfil.dependientes[1].id;
      await act(async () => {
        ctx.updateDependiente(depMenor, 'nombre', 'Sofía');
        ctx.updateDependiente(depMenor, 'parentesco', 'Hijo(a)');
        ctx.updateDependiente(depMenor, 'edad', '6');
      });

      // Deshabilitar Carlos
      await act(async () => {
        ctx.updateHijoCompleto(0, { ...ctx.hijos[0], incluirAnalisis: false });
      });

      const sofiaAhorro = ctx.hijos[1].ahorroAnual;
      expect(sofiaAhorro).toBeGreaterThan(0);

      // Localizar botón "Reporte Asesor" subiendo desde su nodo de texto (sin JSON.stringify circular)
      const findButtonByText = (label: string) => {
        const textNode = root.root.find((n: any) => n.props?.children === label);
        let curr: any = textNode;
        while (curr && typeof curr.props?.onPress !== 'function') {
          curr = curr.parent;
        }
        return curr;
      };

      const asesorBtn = findButtonByText('Reporte Asesor');
      expect(asesorBtn).toBeDefined();

      await act(async () => {
        asesorBtn.props.onPress();
      });
      await act(async () => {
        jest.advanceTimersByTime(600);
      });

      expect(generateSpy).toHaveBeenCalledTimes(1);
      const [passedData, passedType] = generateSpy.mock.calls[0];
      expect(passedType).toBe('asesor');
      expect(passedData.perfil.dependientes).toHaveLength(2);
      expect(passedData.hijos).toHaveLength(1);
      expect(passedData.hijos[0].nombre).toBe('Sofía');
      expect(passedData.totales.educacionAnual).toBeCloseTo(sofiaAhorro, 2);

      // Verificar también "Reporte Cliente"
      const clienteBtn = findButtonByText('Reporte Cliente');
      expect(clienteBtn).toBeDefined();

      await act(async () => {
        clienteBtn.props.onPress();
      });
      await act(async () => {
        jest.advanceTimersByTime(600);
      });

      expect(generateSpy).toHaveBeenCalledTimes(2);
      const [clientData, clientType] = generateSpy.mock.calls[1];
      expect(clientType).toBe('cliente');
      expect(clientData.hijos).toHaveLength(1);
      expect(clientData.hijos[0].nombre).toBe('Sofía');
      expect(clientData.totales.educacionAnual).toBeCloseTo(sofiaAhorro, 2);
    } finally {
      jest.useRealTimers();
      generateSpy.mockRestore();
    }
  });

  it('Editar dependientes en 0-entrevista preserva incluirAnalisis: false sin reactivar al hijo omitido', async () => {
    root = await mountProvider('none');

    await act(async () => {
      ctx.addDependiente();
    });
    const depId = ctx.perfil.dependientes[0].id;
    await act(async () => {
      ctx.updateDependiente(depId, 'nombre', 'Carlos');
      ctx.updateDependiente(depId, 'parentesco', 'Hijo(a)');
      ctx.updateDependiente(depId, 'edad', '24');
    });

    // Deshabilitar análisis educativo de Carlos
    await act(async () => {
      ctx.updateHijoCompleto(0, { ...ctx.hijos[0], incluirAnalisis: false });
    });
    expect(ctx.hijos[0].incluirAnalisis).toBe(false);

    // Editar nombre y edad de Carlos en dependientes (0-entrevista)
    await act(async () => {
      ctx.updateDependiente(depId, 'nombre', 'Carlos Alberto');
      ctx.updateDependiente(depId, 'edad', '25');
    });

    expect(ctx.hijos).toHaveLength(1);
    expect(ctx.hijos[0].nombre).toBe('Carlos Alberto');
    expect(ctx.hijos[0].edad).toBe('25');
    expect(ctx.hijos[0].incluirAnalisis).toBe(false);

    // Agregar un segundo dependiente hijo nuevo -> el nuevo inicia activo y Carlos sigue omitido
    const origNow = Date.now;
    Date.now = () => origNow() + 2000;
    try {
      await act(async () => {
        ctx.addDependiente();
      });
    } finally {
      Date.now = origNow;
    }
    const dep2Id = ctx.perfil.dependientes[1].id;
    await act(async () => {
      ctx.updateDependiente(dep2Id, 'nombre', 'Mateo');
      ctx.updateDependiente(dep2Id, 'parentesco', 'Hijo(a)');
      ctx.updateDependiente(dep2Id, 'edad', '4');
    });

    expect(ctx.hijos).toHaveLength(2);
    expect(ctx.hijos.find((h) => h.id === depId)?.incluirAnalisis).toBe(false);
    expect(ctx.hijos.find((h) => h.id === dep2Id)?.incluirAnalisis).toBe(true);
  });

  it('Guardar local, clientes legacy sin incluirAnalisis y recuperación de borrador (draft_prospect_v1) preservan estado', async () => {
    root = await mountProvider('none');
    await act(async () => { await ctx.bypassLoginForDev('asesor'); });

    // 1. Cliente legacy sin propiedad incluirAnalisis -> debe cargarse como activo (retrocompatible)
    const legacyClient = FIXTURES.SAVED_CLIENT({
      id: 'legacy-1',
      serverId: undefined,
      nombre: 'Cliente Legacy',
      data: FIXTURES.FULL_CLIENT_DATA(),
    });
    expect((legacyClient.data.hijos[0] as any).incluirAnalisis).toBeUndefined();

    await act(async () => { await ctx.cargarProspecto(legacyClient); });
    await act(async () => { jest.runAllTimers(); });
    expect(ctx.hijos).toHaveLength(2);
    expect(ctx.hijos.every((h) => isHijoAnalisisActivo(h))).toBe(true);

    // 2. Nuevo cliente con Luis omitido y Valeria activa
    await act(async () => { ctx.nuevoAnalisis(true); });
    await act(async () => {
      ctx.setNombreCliente('Familia Local');
      ctx.addDependiente();
    });
    const dep1 = ctx.perfil.dependientes[0].id;
    await act(async () => {
      ctx.updateDependiente(dep1, 'nombre', 'Luis');
      ctx.updateDependiente(dep1, 'parentesco', 'Hijo(a)');
      ctx.updateDependiente(dep1, 'edad', '23');
    });

    const origNow = Date.now;
    Date.now = () => origNow() + 1500;
    try {
      await act(async () => { ctx.addDependiente(); });
    } finally {
      Date.now = origNow;
    }
    const dep2 = ctx.perfil.dependientes[1].id;
    await act(async () => {
      ctx.updateDependiente(dep2, 'nombre', 'Valeria');
      ctx.updateDependiente(dep2, 'parentesco', 'Hijo(a)');
      ctx.updateDependiente(dep2, 'edad', '7');
    });

    // Deshabilitar Luis, dejar activa a Valeria
    await act(async () => {
      ctx.updateHijoCompleto(0, { ...ctx.hijos[0], incluirAnalisis: false });
    });

    // 3. Verificar recuperación de borrador (draft_prospect_v1) tras reiniciar el Provider
    await act(async () => { root.unmount(); });
    root = await mountProvider('none');
    await act(async () => { jest.runAllTimers(); });

    expect(ctx.nombreCliente).toBe('Familia Local');
    expect(ctx.perfil.dependientes).toHaveLength(2);
    expect(ctx.hijos).toHaveLength(2);
    expect(ctx.hijos.find((h) => h.nombre === 'Luis')?.incluirAnalisis).toBe(false);
    expect(ctx.hijos.find((h) => h.nombre === 'Valeria')?.incluirAnalisis).toBe(true);

    // 4. Guardar local -> reset -> recargar local
    await act(async () => { await ctx.guardarProspecto(); });
    await act(async () => { jest.runAllTimers(); });

    const saved = ctx.listaClientes.find((c) => c.nombre === 'Familia Local');
    expect(saved).toBeDefined();

    await act(async () => { ctx.nuevoAnalisis(true); });
    expect(ctx.hijos).toHaveLength(0);

    await act(async () => { await ctx.cargarProspecto(saved!); });
    await act(async () => { jest.runAllTimers(); });

    expect(ctx.perfil.dependientes).toHaveLength(2);
    expect(ctx.hijos).toHaveLength(2);
    expect(ctx.hijos.find((h) => h.nombre === 'Luis')?.incluirAnalisis).toBe(false);
    expect(ctx.hijos.find((h) => h.nombre === 'Valeria')?.incluirAnalisis).toBe(true);
  });

  it('Roundtrip completo y ciclo de re-edición en la nube: payload API v17 estricto, Read-After-Write ejecutado y reconstrucción fiel', async () => {
    let lastCapturedPayload: any = null;
    let rawGetCalls = 0;
    const serverUuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

    global.fetch = jest.fn((url: string, opts?: any) => {
      if (opts?.method === 'POST' && url.includes('/api/profiles/new')) {
        lastCapturedPayload = JSON.parse(opts.body);
        const sentClient = lastCapturedPayload?.clients?.[0];
        return Promise.resolve({
          ok: true,
          status: 201,
          // Si ya tenía id, el servidor devuelve data: [] según contrato API v17
          json: () => Promise.resolve({ data: sentClient?.id ? [] : [serverUuid] }),
          text: () => Promise.resolve(''),
        });
      }
      if (url.includes(`/api/profiles/${serverUuid}`)) {
        rawGetCalls += 1;
        const storedData = lastCapturedPayload?.clients?.[0]?.data || {};
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () => Promise.resolve({
            data: JSON.stringify(storedData),
            accompaniment_status: 'unaccompanied',
          }),
          text: () => Promise.resolve(''),
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ profiles: [] }),
        text: () => Promise.resolve(''),
      });
    }) as jest.Mock;

    const mockStorage = require('@react-native-async-storage/async-storage');
    mockStorage.getItem.mockImplementation(async (key: string) => {
      if (key === 'advisor_session') return JSON.stringify(FIXTURES.SESSION());
      return null;
    });

    root = await mountProvider('none');
    await act(async () => { jest.runAllTimers(); });

    // 1. Crear cliente con 1 madre dependiente + 2 hijos (Carlos 24 omitido, Sofía 6 activa)
    await act(async () => {
      ctx.setNombreCliente('Familia Nube');
      ctx.addDependiente();
    });
    const depMadre = ctx.perfil.dependientes[0].id;
    await act(async () => {
      ctx.updateDependiente(depMadre, 'nombre', 'Rosa');
      ctx.updateDependiente(depMadre, 'parentesco', 'Madre');
      ctx.updateDependiente(depMadre, 'edad', '68');
    });

    const origNow = Date.now;
    Date.now = () => origNow() + 1000;
    try {
      await act(async () => { ctx.addDependiente(); });
    } finally {
      Date.now = origNow;
    }
    const depCarlos = ctx.perfil.dependientes[1].id;
    await act(async () => {
      ctx.updateDependiente(depCarlos, 'nombre', 'Carlos');
      ctx.updateDependiente(depCarlos, 'parentesco', 'Hijo(a)');
      ctx.updateDependiente(depCarlos, 'edad', '24');
    });

    Date.now = () => origNow() + 2000;
    try {
      await act(async () => { ctx.addDependiente(); });
    } finally {
      Date.now = origNow;
    }
    const depSofia = ctx.perfil.dependientes[2].id;
    await act(async () => {
      ctx.updateDependiente(depSofia, 'nombre', 'Sofía');
      ctx.updateDependiente(depSofia, 'parentesco', 'Hijo(a)');
      ctx.updateDependiente(depSofia, 'edad', '6');
    });

    // Deshabilitar análisis educativo de Carlos
    const carlosIdx = ctx.hijos.findIndex((h) => h.id === depCarlos);
    expect(carlosIdx).toBeGreaterThanOrEqual(0);
    await act(async () => {
      ctx.updateHijoCompleto(carlosIdx, { ...ctx.hijos[carlosIdx], incluirAnalisis: false });
    });

    // Helper para esperar a que termine la sincronización asíncrona (POST + Read-After-Write GET)
    const waitForSyncIdle = async () => {
      for (let attempt = 0; attempt < 25; attempt++) {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 30));
        });
        if (ctx.syncStatus === 'synced' && rawGetCalls > 0) break;
      }
    };

    // 2. Guardar y sincronizar al servidor
    await act(async () => { await ctx.guardarProspecto(); });
    await waitForSyncIdle();

    // 3. Verificar contrato estricto del payload API v17 enviado al backend
    expect(lastCapturedPayload).toBeDefined();
    const sentData = lastCapturedPayload.clients[0].data;

    expect(sentData.profile.dependents).toHaveLength(3);
    expect(sentData.profile.dependents.map((d: any) => d.name)).toEqual(['Rosa', 'Carlos', 'Sofía']);
    for (const dep of sentData.profile.dependents) {
      expect(Object.keys(dep).sort()).toEqual(['age', 'name', 'notes', 'relationship']);
      expect(Number.isInteger(dep.age)).toBe(true);
    }

    expect(sentData.children).toHaveLength(1);
    expect(sentData.children[0].name).toBe('Sofía');
    expect(sentData.children[0].age).toBe(6);
    expect(Object.keys(sentData.children[0]).sort()).toEqual([
      'age',
      'annual_savings',
      'name',
      'projected_cost',
      'university',
      'years_remaining',
    ]);
    expect(Number.isInteger(sentData.children[0].age)).toBe(true);
    expect(Number.isInteger(sentData.children[0].years_remaining)).toBe(true);
    expect(typeof sentData.children[0].projected_cost).toBe('number');
    expect(typeof sentData.children[0].annual_savings).toBe('number');

    // Read-After-Write realmente ejecutó GET y no reportó discrepancia
    expect(rawGetCalls).toBeGreaterThanOrEqual(1);
    const rawDiscrepancyCalls = (Logger.warn as jest.Mock).mock.calls.filter((call) =>
      String(call[0]).includes('DISCREPANCIA DE DATOS')
    );
    expect(rawDiscrepancyCalls).toHaveLength(0);

    // 4. Limpiar estado y recargar el prospecto directamente desde la nube (GET /api/profiles/:id)
    await act(async () => { ctx.nuevoAnalisis(true); });
    const cloudClient = FIXTURES.SAVED_CLIENT({
      id: serverUuid,
      serverId: serverUuid,
      nombre: 'Familia Nube',
      data: {},
    });

    await act(async () => { await ctx.cargarProspecto(cloudClient); });
    await act(async () => { jest.runAllTimers(); });

    expect(ctx.perfil.dependientes).toHaveLength(3);
    expect(ctx.hijos).toHaveLength(2);
    expect(ctx.hijos[0]).toMatchObject({ nombre: 'Carlos', edad: '24', incluirAnalisis: false });
    expect(ctx.hijos[1]).toMatchObject({ nombre: 'Sofía', edad: '6', incluirAnalisis: true });

    // 5. Re-edición en la nube: reactivar a Carlos -> guardar/sync -> ahora el servidor recibe 2 children
    await act(async () => {
      ctx.updateHijoCompleto(0, {
        ...ctx.hijos[0],
        universidad: 'Tec de Monterrey',
        costoProyectado: 2185906.59,
        ahorroAnual: 2185906.59,
        incluirAnalisis: true,
      });
    });
    const rawBeforeResync1 = rawGetCalls;
    await act(async () => { await ctx.guardarProspecto(); });
    for (let attempt = 0; attempt < 25; attempt++) {
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      if (ctx.syncStatus === 'synced' && rawGetCalls > rawBeforeResync1) break;
    }

    expect(lastCapturedPayload.clients[0].id).toBe(serverUuid);
    expect(lastCapturedPayload.clients[0].data.children).toHaveLength(2);
    expect(lastCapturedPayload.clients[0].data.children.map((c: any) => c.name)).toEqual(['Carlos', 'Sofía']);

    // Recargar desde la nube: ambos activos
    await act(async () => { ctx.nuevoAnalisis(true); });
    await act(async () => { await ctx.cargarProspecto({ ...cloudClient, data: {} }); });
    await act(async () => { jest.runAllTimers(); });

    expect(ctx.hijos).toHaveLength(2);
    expect(ctx.hijos[0]).toMatchObject({ nombre: 'Carlos', incluirAnalisis: true, universidad: 'Tec de Monterrey' });
    expect(ctx.hijos[1]).toMatchObject({ nombre: 'Sofía', incluirAnalisis: true });

    // 6. Volver a omitir a Carlos -> guardar/sync -> el servidor vuelve a recibir 1 child
    await act(async () => {
      ctx.updateHijoCompleto(0, { ...ctx.hijos[0], incluirAnalisis: false });
    });
    const rawBeforeResync2 = rawGetCalls;
    await act(async () => { await ctx.guardarProspecto(); });
    for (let attempt = 0; attempt < 25; attempt++) {
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
      if (ctx.syncStatus === 'synced' && rawGetCalls > rawBeforeResync2) break;
    }

    expect(lastCapturedPayload.clients[0].data.children).toHaveLength(1);
    expect(lastCapturedPayload.clients[0].data.children[0].name).toBe('Sofía');
    expect(lastCapturedPayload.clients[0].data.profile.dependents).toHaveLength(3);
    expect(
      (Logger.warn as jest.Mock).mock.calls.filter((call) =>
        String(call[0]).includes('DISCREPANCIA DE DATOS')
      )
    ).toHaveLength(0);
  });

  it('Nube edge cases: todos omitidos, homónimos con distintas edades, edad editada en Educación y elementos null corruptos', async () => {
    const serverUuidAllOff = '11111111-2222-4333-8444-555555555555';
    const serverUuidSameName = '22222222-3333-4444-8555-666666666666';
    const serverUuidEditedAge = '33333333-4444-4555-8666-777777777777';
    const serverUuidCorrupt = '44444444-5555-4666-8777-888888888888';

    const baseServerData = FIXTURES.FULL_SERVER_DATA();

    const responses: Record<string, any> = {
      [serverUuidAllOff]: {
        ...baseServerData,
        profile: {
          ...baseServerData.profile,
          dependents: [
            { name: 'Mayor', age: 26, relationship: 'Hijo(a)', notes: '' },
            { name: 'Mediano', age: 22, relationship: 'Hijo(a)', notes: '' },
          ],
        },
        children: [],
      },
      [serverUuidSameName]: {
        ...baseServerData,
        profile: {
          ...baseServerData.profile,
          dependents: [
            { name: 'Juan', age: 23, relationship: 'Hijo(a)', notes: '' },
            { name: 'Juan', age: 7, relationship: 'Hijo(a)', notes: '' },
          ],
        },
        children: [
          { name: 'Juan', age: 7, university: 'ITESM', years_remaining: 11, projected_cost: 1500000, annual_savings: 136363.64 },
        ],
      },
      [serverUuidEditedAge]: {
        ...baseServerData,
        profile: {
          ...baseServerData.profile,
          dependents: [
            { name: 'Sofía', age: 6, relationship: 'Hijo(a)', notes: '' },
          ],
        },
        children: [
          { name: 'Sofía', age: 7, university: 'UVM', years_remaining: 11, projected_cost: 900000, annual_savings: 81818.18 },
        ],
      },
      [serverUuidCorrupt]: {
        ...baseServerData,
        profile: {
          ...baseServerData.profile,
          dependents: [
            null,
            { name: 'Elena', age: 25, relationship: 'Hijo(a)', notes: '' },
            undefined,
          ],
        },
        children: [null, undefined],
      },
    };

    global.fetch = jest.fn((url: string) => {
      for (const [uuid, payload] of Object.entries(responses)) {
        if (url.includes(`/api/profiles/${uuid}`)) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: () => Promise.resolve({ data: JSON.stringify(payload), accompaniment_status: 'unaccompanied' }),
          });
        }
      }
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ profiles: [] }) });
    }) as jest.Mock;

    const mockStorage = require('@react-native-async-storage/async-storage');
    mockStorage.getItem.mockImplementation(async (key: string) => {
      if (key === 'advisor_session') return JSON.stringify(FIXTURES.SESSION());
      return null;
    });

    root = await mountProvider('none');
    await act(async () => { jest.runAllTimers(); });

    // Caso 1: Todos los hijos omitidos (children: [])
    await act(async () => {
      await ctx.cargarProspecto(FIXTURES.SAVED_CLIENT({ id: serverUuidAllOff, serverId: serverUuidAllOff, data: {} }));
    });
    await act(async () => { jest.runAllTimers(); });
    expect(ctx.perfil.dependientes).toHaveLength(2);
    expect(ctx.hijos).toHaveLength(2);
    expect(ctx.hijos.every((h) => h.incluirAnalisis === false)).toBe(true);

    // Caso 2: Dos hijos homónimos ("Juan" 23 omitido, "Juan" 7 activo)
    await act(async () => {
      await ctx.cargarProspecto(FIXTURES.SAVED_CLIENT({ id: serverUuidSameName, serverId: serverUuidSameName, data: {} }));
    });
    await act(async () => { jest.runAllTimers(); });
    expect(ctx.hijos).toHaveLength(2);
    expect(ctx.hijos[0]).toMatchObject({ nombre: 'Juan', edad: '23', incluirAnalisis: false });
    expect(ctx.hijos[1]).toMatchObject({ nombre: 'Juan', edad: '7', incluirAnalisis: true, universidad: 'ITESM' });

    // Caso 3: Edad editada en Educación sin duplicar dependiente
    await act(async () => {
      await ctx.cargarProspecto(FIXTURES.SAVED_CLIENT({ id: serverUuidEditedAge, serverId: serverUuidEditedAge, data: {} }));
    });
    await act(async () => { jest.runAllTimers(); });
    expect(ctx.hijos).toHaveLength(1);
    expect(ctx.hijos[0].nombre).toBe('Sofía');
    expect(ctx.hijos[0].incluirAnalisis).toBe(true);
    expect(ctx.hijos[0].universidad).toBe('UVM');

    // Caso 4: Elementos null/undefined en respuesta del servidor no crashean
    await act(async () => {
      await ctx.cargarProspecto(FIXTURES.SAVED_CLIENT({ id: serverUuidCorrupt, serverId: serverUuidCorrupt, data: {} }));
    });
    await act(async () => { jest.runAllTimers(); });
    expect(ctx.perfil.dependientes).toHaveLength(1);
    expect(ctx.hijos).toHaveLength(1);
    expect(ctx.hijos[0]).toMatchObject({ nombre: 'Elena', edad: '25', incluirAnalisis: false });
  });
});
