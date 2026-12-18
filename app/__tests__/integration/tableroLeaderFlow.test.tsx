/**
 * Integration & UI Test: TableroCopiaScreen — Flujo completo de Líder ("Nuevo ADN para otro asesor")
 *
 * Monta <FinancialProvider> + <TableroCopiaScreen /> reales para blindar el flujo
 * end-to-end de la UI y garantizar que la regresión de v1.3.17 (donde nuevoAnalisis()
 * borraba asesorSeleccionadoGlobal inmediatamente después de seleccionarlo) jamás vuelva a ocurrir.
 */
import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { Alert, Platform, Text, TextInput, TouchableOpacity } from 'react-native';

const mockPush = jest.fn();
const mockReplace = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
  }),
}));

import { FinancialProvider, useFinancialData } from '../../context/FinancialContext';
import TableroCopiaScreen from '../../app/(tabs)/8-tablero-demo';

let ctx: ReturnType<typeof useFinancialData>;
const Extractor = () => {
  ctx = useFinancialData();
  return null;
};

const extractText = (node: any): string => {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (typeof node === 'object') {
    if (node.children) return extractText(node.children);
    if (node.props?.children) return extractText(node.props.children);
  }
  return '';
};

const findButtonByText = (root: any, label: string) =>
  root.root
    .findAllByType(TouchableOpacity)
    .find((btn: any) =>
      btn
        .findAllByType(Text)
        .some((t: any) => extractText(t.props.children).trim() === label)
    );

describe('TableroCopiaScreen — Flujo E2E Líder ("Nuevo ADN para otro asesor")', () => {
  let root: any;
  let originalFetch: typeof global.fetch;
  let originalPlatformOS: typeof Platform.OS;

  beforeEach(() => {
    originalFetch = global.fetch;
    originalPlatformOS = Platform.OS;
    (global as any).__clearTestStorage?.();
    jest.clearAllMocks();
  });

  afterEach(async () => {
    global.fetch = originalFetch;
    Object.defineProperty(Platform, 'OS', { value: originalPlatformOS, configurable: true });
    await act(async () => {
      jest.runAllTimers();
    });
    root?.unmount();
    root = undefined;
  });

  it('Flujo Web/Desktop completo: seleccionar asesor → confirmar → guardar → envía advisor_id y muestra "hecho para" + búsqueda sin acentos', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });

    const joseUuid = '4d379d95-da0e-41f1-8708-0ef2cf235309';
    const createdServerUuid = '77777777-1111-4222-8333-999999999999';
    const sentPayloads: any[] = [];
    let cloudProfiles: any[] = [];

    (global.fetch as jest.Mock).mockImplementation(async (url: string, opts?: any) => {
      if (url.includes('/api/login')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            token: 'diego-real-token',
            is_leader: true,
            name: 'Diego Domínguez',
          }),
        };
      }
      if (url.includes('/api/profile-advisors')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            advisors: [
              { id: joseUuid, name: 'JOSE FRANCISCO GONZALEZ POZOS' },
              { id: '88888888-1111-4222-8333-444444444444', name: 'LAURA MARTINEZ' },
            ],
          }),
        };
      }
      if (opts?.method === 'POST' && url.includes('/api/profiles/new')) {
        const parsed = JSON.parse(opts.body);
        sentPayloads.push(parsed);
        const sentClient = parsed.clients[0];
        cloudProfiles = [
          {
            id: createdServerUuid,
            client_name: sentClient.name,
            status: sentClient.acquisition_status,
            accompaniment_status: sentClient.accompaniment_status,
            created_at: '2026-12-18T10:30:00Z',
            relationship: sentClient.advisor_id
              ? { created_for: 'JOSE FRANCISCO GONZALEZ POZOS' }
              : {},
          },
        ];
        return {
          status: 201,
          ok: true,
          json: async () => ({ data: [createdServerUuid] }),
        };
      }
      if (url.includes(`/api/profiles/${createdServerUuid}`) && (!opts?.method || opts.method === 'GET')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({
            id: createdServerUuid,
            client_name: 'CARLOS ALBERTO MARQUEZ ANAYA',
            data: {
              profile: { phone: '5511223344' },
              priority_levels: [{}, {}, {}, {}],
              referrals: [],
              children: [],
            },
          }),
        };
      }
      if (url.includes('/api/profiles') && (!opts?.method || opts.method === 'GET')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({ profiles: cloudProfiles }),
        };
      }
      return {
        status: 200,
        ok: true,
        json: async () => ({ access_expires_at: null }),
      };
    });

    await act(async () => {
      root = renderer.create(
        <FinancialProvider>
          <Extractor />
          <TableroCopiaScreen />
        </FinancialProvider>
      );
    });

    await act(async () => {
      await ctx.login('diegodominguez.metlife@gmail.com', 'password123');
    });
    await act(async () => {
      await ctx.verificarLider();
    });

    // 1. Abrir modal "Nuevo ADN para otro asesor"
    const btnOtroAsesor = findButtonByText(root, 'Nuevo ADN para otro asesor');
    expect(btnOtroAsesor).toBeDefined();
    await act(async () => {
      btnOtroAsesor.props.onPress();
    });

    // 2. Buscar al asesor usando acento ("josé") para validar normalización de búsqueda
    const advisorSearchInput = root.root
      .findAllByType(TextInput)
      .find((i: any) => i.props.placeholder === 'Buscar asesor...');
    expect(advisorSearchInput).toBeDefined();
    await act(async () => {
      advisorSearchInput.props.onChangeText('  josé  ');
    });

    const btnJose = findButtonByText(root, 'JOSE FRANCISCO GONZALEZ POZOS');
    expect(btnJose).toBeDefined();
    await act(async () => {
      btnJose.props.onPress();
      await new Promise((r) => setTimeout(r, 200));
    });

    // 3. Confirmar en el modal de confirmación ("Continuar")
    const btnContinuar = findButtonByText(root, 'Continuar');
    expect(btnContinuar).toBeDefined();
    await act(async () => {
      btnContinuar.props.onPress();
    });

    // CRÍTICO: El asesor NO debe haber sido borrado por nuevoAnalisis()
    expect(ctx.asesorSeleccionadoGlobal).toEqual({
      id: joseUuid,
      nombre: 'JOSE FRANCISCO GONZALEZ POZOS',
    });
    expect(extractText(root.toJSON())).toContain('Prospecto para: JOSE FRANCISCO GONZALEZ POZOS');

    // 4. Capturar prospecto y pulsar "Guardar/Actualizar"
    await act(async () => {
      ctx.setNombreCliente('CARLOS ALBERTO MARQUEZ ANAYA');
      ctx.updatePerfil('telefono', '5511223344');
    });

    const btnGuardar = findButtonByText(root, 'Guardar/Actualizar');
    expect(btnGuardar).toBeDefined();
    await act(async () => {
      btnGuardar.props.onPress();
    });

    // Paso 1 (Modal de Estatus): debe mostrar claramente "Hecho para: ..."
    expect(extractText(root.toJSON())).toContain('Hecho para: JOSE FRANCISCO GONZALEZ POZOS');

    const btnGuardarEstado = findButtonByText(root, 'Guardar Estado');
    expect(btnGuardarEstado).toBeDefined();
    await act(async () => {
      btnGuardarEstado.props.onPress();
      await new Promise((r) => setTimeout(r, 300));
    });

    // Paso 2 (Modal de Acompañamiento): debe seguir mostrando "Hecho para: ..."
    expect(extractText(root.toJSON())).toContain('Hecho para: JOSE FRANCISCO GONZALEZ POZOS');

    const btnGuardarSinAcomp = findButtonByText(root, 'Guardar sin acompañamiento');
    expect(btnGuardarSinAcomp).toBeDefined();
    await act(async () => {
      await btnGuardarSinAcomp.props.onPress();
      await new Promise((r) => setTimeout(r, 700));
    });

    // 5. Verificar que POST /api/profiles/new incluyó advisor_id del asesor del equipo
    expect(sentPayloads.length).toBe(1);
    expect(sentPayloads[0].clients[0].name).toBe('CARLOS ALBERTO MARQUEZ ANAYA');
    expect(sentPayloads[0].clients[0].advisor_id).toBe(joseUuid);
    expect(sentPayloads[0].clients[0].id).toBeUndefined();

    // 6. Verificar que tras recargar la nube el Panel muestra la etiqueta "hecho para: ..."
    expect(ctx.asesorSeleccionadoGlobal).toBeNull();
    expect(extractText(root.toJSON())).toContain('hecho para: JOSE FRANCISCO GONZALEZ POZOS');

    // 7. Verificar barra de búsqueda insensible a acentos y espacios ("  Márquez  ")
    const mainSearchInput = root.root
      .findAllByType(TextInput)
      .find((i: any) => i.props.placeholder === 'Buscar...');
    expect(mainSearchInput).toBeDefined();
    await act(async () => {
      mainSearchInput.props.onChangeText('  Márquez  ');
    });
    expect(extractText(root.toJSON())).toContain('CARLOS ALBERTO MARQUEZ ANAYA');
  });

  it('Botón normal "Nuevo" limpia un asesor previamente seleccionado (tanto en Web como en Nativo)', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'ios', configurable: true });

    const joseUuid = '4d379d95-da0e-41f1-8708-0ef2cf235309';

    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (url.includes('/api/login')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({ token: 'leader-ios-tok', is_leader: true, name: 'Líder iOS' }),
        };
      }
      if (url.includes('/api/profile-advisors')) {
        return {
          status: 200,
          ok: true,
          json: async () => ({ advisors: [{ id: joseUuid, name: 'JOSE FRANCISCO' }] }),
        };
      }
      return { status: 200, ok: true, json: async () => ({ profiles: [], access_expires_at: null }) };
    });

    await act(async () => {
      root = renderer.create(
        <FinancialProvider>
          <Extractor />
          <TableroCopiaScreen />
        </FinancialProvider>
      );
    });

    await act(async () => {
      await ctx.login('lider@vigvita.com', 'password123');
    });
    await act(async () => {
      await ctx.verificarLider();
    });

    // Seleccionar asesor vía modal en iOS (confirmarAccion usa Alert.alert)
    const btnOtroAsesor = findButtonByText(root, 'Nuevo ADN para otro asesor');
    await act(async () => {
      btnOtroAsesor.props.onPress();
    });
    const btnJose = findButtonByText(root, 'JOSE FRANCISCO');
    await act(async () => {
      btnJose.props.onPress();
      await new Promise((r) => setTimeout(r, 200));
    });

    const alertMock = Alert.alert as jest.Mock;
    expect(alertMock).toHaveBeenCalled();
    const firstButtons = alertMock.mock.calls[alertMock.mock.calls.length - 1][2];
    const acceptSelect = firstButtons.find((b: any) => b.text === 'Aceptar');
    await act(async () => {
      acceptSelect.onPress();
    });

    expect(ctx.asesorSeleccionadoGlobal).toEqual({ id: joseUuid, nombre: 'JOSE FRANCISCO' });

    // Pulsar botón normal "Nuevo" y aceptar (simulando argumento inesperado de Alert en nativo)
    alertMock.mockClear();
    const btnNuevo = findButtonByText(root, 'Nuevo');
    await act(async () => {
      btnNuevo.props.onPress();
    });
    const secondButtons = alertMock.mock.calls[alertMock.mock.calls.length - 1][2];
    const acceptNuevo = secondButtons.find((b: any) => b.text === 'Aceptar');
    await act(async () => {
      acceptNuevo.onPress('unexpected-native-arg');
    });

    expect(ctx.asesorSeleccionadoGlobal).toBeNull();
  });
});
