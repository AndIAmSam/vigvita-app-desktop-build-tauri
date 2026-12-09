/**
 * Unit Test: ConfiguracionScreen (API Desktop v19 — Enviar Reporte de Soporte)
 *
 * Verifica:
 * - Eliminación completa de "Descargar registros (Logs)" y contraseña interna.
 * - Visibilidad condicional del botón "Enviar reporte de soporte" según `canSendReports`.
 * - Flujo completo del modal de envío (éxito, preservación de comentario en error, offline).
 */
import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { Linking, Text, TextInput, TouchableOpacity } from 'react-native';

const mockPush = jest.fn();
const mockReplace = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
  }),
}));

const mockFinancialData: any = {
  advisor: { id: 'ADV-1', nombre: 'Asesor Prueba', email: 'asesor@vigvita.com', token: 'tok', training: false },
  listaClientes: [],
  forceSync: jest.fn(async () => 'ok'),
  logout: jest.fn(async () => {}),
  showAlert: jest.fn(),
  isOnline: true,
  canSendReports: true,
  isSendingReport: false,
  sendAppReport: jest.fn(async () => ({
    ok: true,
    status: 201,
    userMessage: 'Tu reporte técnico se envió correctamente al equipo de soporte.',
  })),
};

jest.mock('../../context/FinancialContext', () => ({
  useFinancialData: () => mockFinancialData,
}));

import ConfiguracionScreen from '../../app/(tabs)/10-configuracion';
import {
  APP_VERSION,
  APP_RELEASE_NOTES,
  PRIVACY_POLICY_URL,
  TERMS_AND_CONDITIONS_URL,
} from '../../constants/AppInfo';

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

const findButtonByLabel = (root: any, label: string) =>
  root.root
    .findAllByType(TouchableOpacity)
    .find((btn: any) =>
      btn
        .findAllByType(Text)
        .some((t: any) => extractText(t.props.children).trim() === label)
    );

describe('ConfiguracionScreen (API Desktop v19)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFinancialData.advisor = { id: 'ADV-1', nombre: 'Asesor Prueba', email: 'asesor@vigvita.com', token: 'tok', training: false };
    mockFinancialData.listaClientes = [];
    mockFinancialData.forceSync = jest.fn(async () => 'ok');
    mockFinancialData.logout = jest.fn(async () => {});
    mockFinancialData.isOnline = true;
    mockFinancialData.canSendReports = true;
    mockFinancialData.isSendingReport = false;
    mockFinancialData.sendAppReport = jest.fn(async () => ({
      ok: true,
      status: 201,
      userMessage: 'Tu reporte técnico se envió correctamente al equipo de soporte.',
    }));
  });

  it('muestra "Enviar reporte de soporte", elimina "Descargar registros (Logs)" y usa APP_VERSION', () => {
    let root: any;
    act(() => {
      root = renderer.create(<ConfiguracionScreen />);
    });

    const fullText = extractText(root.toJSON());
    expect(fullText).toContain('Enviar reporte de soporte');
    expect(fullText).toContain(`v${APP_VERSION}`);
    expect(fullText).not.toContain('Descargar registros');
    expect(fullText).not.toContain('Código de Acceso');
    expect(fullText).not.toContain('VIG-ADN-7249');

    root.unmount();
  });

  it('oculta la sección de envío de reporte cuando canSendReports es false (roles fuera de los 5 permitidos)', () => {
    mockFinancialData.canSendReports = false;

    let root: any;
    act(() => {
      root = renderer.create(<ConfiguracionScreen />);
    });

    const fullText = extractText(root.toJSON());
    expect(fullText).not.toContain('Enviar reporte de soporte');

    root.unmount();
  });

  it('envía el reporte con comentario, limpia el campo en éxito y muestra alerta', async () => {
    let root: any;
    act(() => {
      root = renderer.create(<ConfiguracionScreen />);
    });

    const sendOptionBtn = findButtonByLabel(root, 'Enviar reporte de soporte');
    expect(sendOptionBtn).toBeDefined();

    act(() => {
      sendOptionBtn.props.onPress();
    });

    const textInput = root.root.findByType(TextInput);
    act(() => {
      textInput.props.onChangeText('Se congeló la pantalla al guardar');
    });

    const submitBtn = findButtonByLabel(root, 'Enviar');
    expect(submitBtn).toBeDefined();

    await act(async () => {
      await submitBtn.props.onPress();
    });

    expect(mockFinancialData.sendAppReport).toHaveBeenCalledWith('Se congeló la pantalla al guardar');
    expect(mockFinancialData.showAlert).toHaveBeenCalledWith(
      'Tu reporte técnico se envió correctamente al equipo de soporte.'
    );

    root.unmount();
  });

  it('conserva el comentario y muestra error inline cuando sendAppReport falla (ej. 409 hourly limit)', async () => {
    mockFinancialData.sendAppReport = jest.fn(async () => ({
      ok: false,
      code: 'hourly_limit',
      status: 409,
      userMessage: 'Has alcanzado el límite de 10 reportes por hora. Espera un momento antes de enviar otro.',
    }));

    let root: any;
    act(() => {
      root = renderer.create(<ConfiguracionScreen />);
    });

    const sendOptionBtn = findButtonByLabel(root, 'Enviar reporte de soporte');
    act(() => {
      sendOptionBtn.props.onPress();
    });

    const textInput = root.root.findByType(TextInput);
    act(() => {
      textInput.props.onChangeText('Mi comentario importante');
    });

    const submitBtn = findButtonByLabel(root, 'Enviar');
    await act(async () => {
      await submitBtn.props.onPress();
    });

    const afterText = extractText(root.toJSON());
    expect(afterText).toContain('10 reportes por hora');
    expect(root.root.findByType(TextInput).props.value).toBe('Mi comentario importante');

    root.unmount();
  });

  it('muestra aviso offline y deshabilita el botón Enviar cuando no hay conexión', () => {
    mockFinancialData.isOnline = false;

    let root: any;
    act(() => {
      root = renderer.create(<ConfiguracionScreen />);
    });

    const sendOptionBtn = findButtonByLabel(root, 'Enviar reporte de soporte');
    act(() => {
      sendOptionBtn.props.onPress();
    });

    const modalText = extractText(root.toJSON());
    expect(modalText).toContain('Sin conexión a internet');
    const submitBtn = findButtonByLabel(root, 'Enviar');
    expect(submitBtn.props.disabled).toBe(true);

    root.unmount();
  });

  it('muestra progreso de carga y bloquea cancelar/enviar mientras isSendingReport es true', () => {
    mockFinancialData.isSendingReport = true;

    let root: any;
    act(() => {
      root = renderer.create(<ConfiguracionScreen />);
    });

    const sendOptionBtn = findButtonByLabel(root, 'Enviar reporte de soporte');
    act(() => {
      sendOptionBtn.props.onPress();
    });

    const modalText = extractText(root.toJSON());
    expect(modalText).toContain('hasta 1 minuto');
    const submitBtn = findButtonByLabel(root, 'Enviando...');
    const cancelBtn = findButtonByLabel(root, 'Cancelar');
    expect(submitBtn.props.disabled).toBe(true);
    expect(cancelBtn.props.disabled).toBe(true);

    root.unmount();
  });

  it('redirige al login si sendAppReport devuelve session_expired', async () => {
    mockFinancialData.sendAppReport = jest.fn(async () => ({
      ok: false,
      code: 'session_expired',
      status: 404,
      userMessage: 'Tu sesión ha expirado o fue revocada. Inicia sesión nuevamente.',
    }));

    let root: any;
    act(() => {
      root = renderer.create(<ConfiguracionScreen />);
    });

    const sendOptionBtn = findButtonByLabel(root, 'Enviar reporte de soporte');
    act(() => {
      sendOptionBtn.props.onPress();
    });

    const submitBtn = findButtonByLabel(root, 'Enviar');
    await act(async () => {
      await submitBtn.props.onPress();
    });

    expect(mockReplace).toHaveBeenCalledWith('/');
    root.unmount();
  });

  it('renderiza las notas de versión dinámicamente desde constants/AppInfo.ts', () => {
    let root: any;
    act(() => {
      root = renderer.create(<ConfiguracionScreen />);
    });

    const notesBtn = findButtonByLabel(root, 'Notas de versión');
    expect(notesBtn).toBeDefined();
    act(() => {
      notesBtn.props.onPress();
    });

    const modalText = extractText(root.toJSON());
    expect(modalText).toContain(`Versión ${APP_VERSION}`);
    for (const section of APP_RELEASE_NOTES) {
      expect(modalText).toContain(`${section.sectionTitle} (v${APP_VERSION}):`);
      for (const item of section.items) {
        if (item.title) expect(modalText).toContain(item.title);
        expect(modalText).toContain(item.description);
      }
    }

    root.unmount();
  });

  it('advierte sobre prospectos sin sincronizar al cerrar sesión y permite "Sincronizar y Salir" si hay conexión', async () => {
    mockFinancialData.listaClientes = [
      { id: 'p1', nombre: 'Pendiente 1', sincronizado: false },
      { id: 'p2', nombre: 'Sincronizado 1', sincronizado: true },
    ];

    let root: any;
    act(() => {
      root = renderer.create(<ConfiguracionScreen />);
    });

    const logoutOption = findButtonByLabel(root, 'Cerrar Sesión');
    act(() => {
      logoutOption.props.onPress();
    });

    const modalText = extractText(root.toJSON());
    expect(modalText).toContain('Tienes 1 prospecto(s) sin sincronizar');
    const syncAndExitBtn = findButtonByLabel(root, 'Sincronizar y Salir');
    expect(syncAndExitBtn).toBeDefined();

    await act(async () => {
      await syncAndExitBtn.props.onPress();
    });

    expect(mockFinancialData.forceSync).toHaveBeenCalledTimes(1);
    expect(mockFinancialData.logout).toHaveBeenCalledWith('manual');
    expect(mockReplace).toHaveBeenCalledWith('/');
    root.unmount();
  });

  it('muestra de forma permanente Aviso de Privacidad y Términos y Condiciones y los abre en el navegador externo', async () => {
    const openUrlSpy = jest.spyOn(Linking, 'openURL').mockResolvedValue(true as any);
    mockFinancialData.canSendReports = false;

    let root: any;
    act(() => {
      root = renderer.create(<ConfiguracionScreen />);
    });

    const privacyBtn = findButtonByLabel(root, 'Aviso de Privacidad');
    const termsBtn = findButtonByLabel(root, 'Términos y Condiciones');
    expect(privacyBtn).toBeDefined();
    expect(termsBtn).toBeDefined();

    await act(async () => {
      await privacyBtn.props.onPress();
      await termsBtn.props.onPress();
    });

    expect(openUrlSpy).toHaveBeenCalledWith(PRIVACY_POLICY_URL);
    expect(openUrlSpy).toHaveBeenCalledWith(TERMS_AND_CONDITIONS_URL);

    openUrlSpy.mockRestore();
    root.unmount();
  });
});
