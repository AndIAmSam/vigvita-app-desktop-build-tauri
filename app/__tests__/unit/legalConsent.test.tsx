/**
 * Unit Tests: Consentimiento Legal (Login + Utilidades + Apertura Externa)
 *
 * Verifica:
 * - Constantes oficiales (URLs y versión 2026-12-v1).
 * - Persistencia local por correo normalizado (hasheado, sin correo en claro) y por versión.
 * - Aislamiento entre distintos correos y re-exigencia al subir la versión.
 * - Apertura en navegador externo (Linking.openURL y puente Tauri opener/shell).
 * - Pantalla de Login: checkbox desmarcada por defecto, texto exacto, enlaces sin marcar
 *   la casilla, bloqueo y mensaje exacto si no está marcada, recordatorio tras login exitoso.
 */
import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { Linking, Platform, Text, TextInput, TouchableOpacity } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

const mockReplace = jest.fn();
const mockLogin = jest.fn();
const mockBypassLoginForDev = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({
    replace: mockReplace,
    push: jest.fn(),
  }),
}));

const mockFinancialData: any = {
  login: mockLogin,
  isAuthenticated: false,
  bypassLoginForDev: mockBypassLoginForDev,
};

jest.mock('../../context/FinancialContext', () => ({
  useFinancialData: () => mockFinancialData,
}));

import LoginScreen from '../../app/index';
import {
  PRIVACY_POLICY_URL,
  TERMS_AND_CONDITIONS_URL,
  LEGAL_CONSENT_VERSION,
} from '../../constants/AppInfo';
import {
  LEGAL_CONSENT_STORAGE_KEY,
  LEGAL_CONSENT_REQUIRED_ERROR,
  hasAcceptedLegalConsent,
  saveLegalConsentForUser,
  openExternalUrl,
  _resetLegalConsentQueueForTests,
} from '../../utils/legalConsent';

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

const findTextNode = (root: any, exactText: string) =>
  root.root
    .findAllByType(Text)
    .find((t: any) => extractText(t.props.children) === exactText);

describe('Legal Consent — Utilidades, Enlaces Externos y Pantalla de Login', () => {
  let openUrlSpy: jest.SpyInstance;

  beforeEach(() => {
    global.__clearTestStorage?.();
    _resetLegalConsentQueueForTests();
    jest.clearAllMocks();
    mockFinancialData.isAuthenticated = false;
    mockLogin.mockResolvedValue({ success: true });
    openUrlSpy = jest.spyOn(Linking, 'openURL').mockResolvedValue(true as any);
  });

  afterEach(() => {
    openUrlSpy.mockRestore();
  });

  describe('1. Constantes y almacenamiento local por correo y versión', () => {
    it('define las URLs oficiales exactas y la versión vigente 2026-12-v1', () => {
      expect(PRIVACY_POLICY_URL).toBe('https://panel.vigvita.com.mx/privacy-policy');
      expect(TERMS_AND_CONDITIONS_URL).toBe('https://panel.vigvita.com.mx/terms-and-conditions');
      expect(LEGAL_CONSENT_VERSION).toBe('2026-12-v1');
      expect(LEGAL_CONSENT_REQUIRED_ERROR).toBe(
        'Debes leer y aceptar el Aviso de Privacidad y los Términos y Condiciones para iniciar sesión.'
      );
    });

    it('recuerda aceptación por correo normalizado y versión, aislando cuentas y sin exponer correo en claro', async () => {
      expect(await hasAcceptedLegalConsent('asesor1@vigvita.com')).toBe(false);

      await saveLegalConsentForUser('  Asesor1@VigVita.COM ');

      expect(await hasAcceptedLegalConsent('asesor1@vigvita.com')).toBe(true);
      expect(await hasAcceptedLegalConsent('ASESOR1@vigvita.com')).toBe(true);
      // Otra cuenta en el mismo dispositivo debe volver a aceptarlo
      expect(await hasAcceptedLegalConsent('asesor2@vigvita.com')).toBe(false);
      // Si en el futuro sube la versión, debe volver a exigirse
      expect(await hasAcceptedLegalConsent('asesor1@vigvita.com', '2027-01-v1')).toBe(false);

      const raw = await AsyncStorage.getItem(LEGAL_CONSENT_STORAGE_KEY);
      expect(raw).toBeTruthy();
      expect(raw).toContain('2026-12-v1');
      expect(raw!.toLowerCase()).not.toContain('asesor1@vigvita.com');
    });

    it('openExternalUrl abre mediante Linking.openURL en móvil/web y usa opener de Tauri cuando está presente', async () => {
      await openExternalUrl(PRIVACY_POLICY_URL);
      expect(openUrlSpy).toHaveBeenCalledWith(PRIVACY_POLICY_URL);

      openUrlSpy.mockClear();
      const origOS = Platform.OS;
      const origWindow = (global as any).window;
      const invokeMock = jest.fn(async (cmd: string) => {
        if (cmd === 'plugin:opener|open_url') return undefined;
        throw new Error('unsupported');
      });

      Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true, writable: true });
      Object.defineProperty(global, 'window', {
        value: {
          ...(origWindow || {}),
          __TAURI_INTERNALS__: { invoke: invokeMock },
        },
        configurable: true,
        writable: true,
      });

      try {
        await openExternalUrl(TERMS_AND_CONDITIONS_URL);
        expect(invokeMock).toHaveBeenCalledWith('plugin:opener|open_url', {
          url: TERMS_AND_CONDITIONS_URL,
        });
        expect(openUrlSpy).not.toHaveBeenCalled();

        // Fallback limpio a Linking.openURL si Tauri no tiene plugins registrados
        invokeMock.mockRejectedValue(new Error('not registered'));
        await openExternalUrl(PRIVACY_POLICY_URL);
        expect(openUrlSpy).toHaveBeenCalledWith(PRIVACY_POLICY_URL);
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

  describe('2. Pantalla de Inicio de Sesión (LoginScreen)', () => {
    const mountLogin = async () => {
      let root: any;
      await act(async () => {
        root = renderer.create(<LoginScreen />);
      });
      return root;
    };

    it('inicia con la casilla desmarcada por defecto y muestra el texto exacto con enlaces externos', async () => {
      const root = await mountLogin();

      const checkbox = root.root.findByProps({ testID: 'legal-consent-checkbox' });
      expect(checkbox.props.accessibilityState).toEqual({ checked: false });

      const fullText = extractText(root.toJSON());
      expect(fullText).toContain(
        'He leído y acepto el Aviso de Privacidad y los Términos y Condiciones.'
      );

      // Pulsar cada enlace abre su URL oficial sin marcar la casilla
      const privacyLink = findTextNode(root, 'Aviso de Privacidad');
      const termsLink = findTextNode(root, 'Términos y Condiciones');
      expect(privacyLink).toBeDefined();
      expect(termsLink).toBeDefined();

      await act(async () => {
        privacyLink.props.onPress();
        termsLink.props.onPress();
      });

      expect(openUrlSpy).toHaveBeenCalledWith(PRIVACY_POLICY_URL);
      expect(openUrlSpy).toHaveBeenCalledWith(TERMS_AND_CONDITIONS_URL);
      expect(
        root.root.findByProps({ testID: 'legal-consent-checkbox' }).props.accessibilityState
      ).toEqual({ checked: false });

      root.unmount();
    });

    it('bloquea el inicio de sesión y muestra el aviso exacto si la casilla no está marcada', async () => {
      const root = await mountLogin();

      const [emailInput, passwordInput] = root.root.findAllByType(TextInput);
      act(() => {
        emailInput.props.onChangeText('asesor@vigvita.com');
        passwordInput.props.onChangeText('secret123');
      });

      const loginBtn = findButtonByLabel(root, 'INICIAR SESIÓN');
      expect(loginBtn).toBeDefined();

      await act(async () => {
        await loginBtn.props.onPress();
      });

      expect(mockLogin).not.toHaveBeenCalled();
      expect(mockReplace).not.toHaveBeenCalled();
      expect(extractText(root.toJSON())).toContain(LEGAL_CONSENT_REQUIRED_ERROR);

      root.unmount();
    });

    it('permite iniciar sesión al marcar la casilla y recuerda aceptación solo tras login exitoso', async () => {
      mockLogin.mockResolvedValueOnce({ success: false, error: 'invalid_credentials' });
      const root = await mountLogin();

      const [emailInput, passwordInput] = root.root.findAllByType(TextInput);
      act(() => {
        emailInput.props.onChangeText('asesor@vigvita.com');
        passwordInput.props.onChangeText('badpass');
      });

      const checkbox = root.root.findByProps({ testID: 'legal-consent-checkbox' });
      act(() => {
        checkbox.props.onPress();
      });

      const loginBtn = findButtonByLabel(root, 'INICIAR SESIÓN');
      await act(async () => {
        await loginBtn.props.onPress();
      });

      // Login fallido NO guarda consentimiento recordado
      expect(mockLogin).toHaveBeenCalledTimes(1);
      expect(await hasAcceptedLegalConsent('asesor@vigvita.com')).toBe(false);

      // Login exitoso SÍ guarda consentimiento para ese correo y versión vigente
      mockLogin.mockResolvedValueOnce({ success: true });
      act(() => {
        passwordInput.props.onChangeText('goodpass');
      });
      await act(async () => {
        await loginBtn.props.onPress();
      });

      expect(mockLogin).toHaveBeenCalledWith('asesor@vigvita.com', 'goodpass');
      expect(mockReplace).toHaveBeenCalledWith('/(tabs)/8-tablero-demo');
      expect(await hasAcceptedLegalConsent('asesor@vigvita.com', LEGAL_CONSENT_VERSION)).toBe(true);

      root.unmount();
    });

    it('recuerda por correo y versión vigente en futuros inicios, pero vuelve a exigir si cambia el correo o la versión', async () => {
      await saveLegalConsentForUser('guardado@vigvita.com', LEGAL_CONSENT_VERSION);
      await saveLegalConsentForUser('viejo@vigvita.com', '2025-01-v0');

      const root = await mountLogin();
      const [emailInput, passwordInput] = root.root.findAllByType(TextInput);

      // Desmarcada por defecto al abrir Login
      expect(
        root.root.findByProps({ testID: 'legal-consent-checkbox' }).props.accessibilityState
      ).toEqual({ checked: false });

      // Al escribir el correo que ya aceptó la versión vigente -> se marca automáticamente
      act(() => {
        emailInput.props.onChangeText('Guardado@VigVita.com');
      });
      expect(
        root.root.findByProps({ testID: 'legal-consent-checkbox' }).props.accessibilityState
      ).toEqual({ checked: true });

      // Si cambia a otro correo sin aceptación -> se desmarca y vuelve a exigirse
      act(() => {
        emailInput.props.onChangeText('otro@vigvita.com');
        passwordInput.props.onChangeText('secret123');
      });
      expect(
        root.root.findByProps({ testID: 'legal-consent-checkbox' }).props.accessibilityState
      ).toEqual({ checked: false });

      const loginBtn = findButtonByLabel(root, 'INICIAR SESIÓN');
      await act(async () => {
        await loginBtn.props.onPress();
      });
      expect(mockLogin).not.toHaveBeenCalled();
      expect(extractText(root.toJSON())).toContain(LEGAL_CONSENT_REQUIRED_ERROR);

      // Si un correo aceptó una versión anterior -> permanece desmarcada y vuelve a exigirse
      act(() => {
        emailInput.props.onChangeText('viejo@vigvita.com');
      });
      expect(
        root.root.findByProps({ testID: 'legal-consent-checkbox' }).props.accessibilityState
      ).toEqual({ checked: false });

      root.unmount();
    });
  });
});
