/**
 * Unit Test: Device Info & Per-Account Device Token (VigADN Desktop API v19)
 */
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import localforage from 'localforage';
import Constants from 'expo-constants';
import {
  DEVICE_TOKENS_STORAGE_KEY,
  LEGACY_DEVICE_ID_STORAGE_KEY,
  MAX_APP_VERSION_CHARS,
  MAX_DEVICE_NAME_CHARS,
  MAX_OS_CHARS,
  isValidDeviceToken,
  isValidSemverVersion,
  normalizeAccountKey,
  getDeviceTokenForUser,
  saveDeviceTokenForUser,
  cleanupLegacyDeviceId,
  getAppVersion,
  getOsInfo,
  getDeviceName,
  getLoginDevicePayload,
  getAppReportDeviceMetadata,
  _resetDeviceInfoCacheForTests,
} from '../../utils/deviceInfo';
import { APP_VERSION } from '../../constants/AppInfo';

const TOKEN_A1 = 'a'.repeat(64);
const TOKEN_A2 = '0123456789abcdef'.repeat(4);
const TOKEN_B1 = 'b'.repeat(64);

describe('Device Info & Per-Account Device Token (API Desktop v19)', () => {
  const origDescriptors = {
    OS: Object.getOwnPropertyDescriptor(Platform, 'OS'),
    Version: Object.getOwnPropertyDescriptor(Platform, 'Version'),
    isPad: Object.getOwnPropertyDescriptor(Platform, 'isPad'),
    constants: Object.getOwnPropertyDescriptor(Platform, 'constants'),
  };
  const origDeviceName = (Constants as any).deviceName;
  const origConstantsPlatform = (Constants as any).platform;
  const origNavigator = (global as any).navigator;

  const setPlatformProp = (prop: 'OS' | 'Version' | 'isPad' | 'constants', value: any) => {
    Object.defineProperty(Platform, prop, {
      value,
      configurable: true,
      writable: true,
    });
  };

  const restorePlatformProps = () => {
    (['OS', 'Version', 'isPad', 'constants'] as const).forEach((prop) => {
      const desc = origDescriptors[prop];
      if (desc) {
        Object.defineProperty(Platform, prop, desc);
      } else {
        delete (Platform as any)[prop];
      }
    });
  };

  beforeEach(() => {
    global.__clearTestStorage?.();
    _resetDeviceInfoCacheForTests();
    jest.clearAllMocks();
    restorePlatformProps();
    (Constants as any).deviceName = origDeviceName;
    (Constants as any).platform = origConstantsPlatform;
  });

  afterEach(() => {
    restorePlatformProps();
    (Constants as any).deviceName = origDeviceName;
    (Constants as any).platform = origConstantsPlatform;
    if (origNavigator === undefined) {
      delete (global as any).navigator;
    } else {
      Object.defineProperty(global, 'navigator', {
        value: origNavigator,
        configurable: true,
        writable: true,
      });
    }
  });

  describe('isValidDeviceToken y normalizeAccountKey', () => {
    it('acepta únicamente cadenas de exactamente 64 caracteres hexadecimales', () => {
      expect(isValidDeviceToken(TOKEN_A1)).toBe(true);
      expect(isValidDeviceToken(TOKEN_A2.toUpperCase())).toBe(true);
      expect(isValidDeviceToken(`  ${TOKEN_A1}  `)).toBe(true);

      expect(isValidDeviceToken('')).toBe(false);
      expect(isValidDeviceToken('a'.repeat(63))).toBe(false);
      expect(isValidDeviceToken('a'.repeat(65))).toBe(false);
      expect(isValidDeviceToken('g'.repeat(64))).toBe(false);
      expect(isValidDeviceToken('123e4567-e89b-12d3-a456-426614174000')).toBe(false); // UUID != 64 hex
      expect(isValidDeviceToken(12345)).toBe(false);
      expect(isValidDeviceToken(null)).toBe(false);
      expect(isValidDeviceToken(undefined)).toBe(false);
    });

    it('normaliza correos recortando espacios y pasando a minúsculas', () => {
      expect(normalizeAccountKey('  Carlos@VigVita.COM ')).toBe('carlos@vigvita.com');
    });
  });

  describe('getDeviceTokenForUser y saveDeviceTokenForUser (secreto por cuenta)', () => {
    it('retorna undefined si la cuenta no tiene token guardado (la app nunca genera uno)', async () => {
      setPlatformProp('OS', 'ios');
      expect(await getDeviceTokenForUser('nuevo@vigvita.com')).toBeUndefined();
      expect(AsyncStorage.setItem).not.toHaveBeenCalled();
    });

    it('guarda, recupera y reemplaza el device_token por cuenta (case-insensitive) sin sobrescribir otras cuentas', async () => {
      setPlatformProp('OS', 'ios');

      await saveDeviceTokenForUser('UsuarioA@VigVita.com', TOKEN_A1);
      await saveDeviceTokenForUser('usuarioB@vigvita.com', TOKEN_B1);

      expect(await getDeviceTokenForUser('usuarioa@vigvita.com')).toBe(TOKEN_A1);
      expect(await getDeviceTokenForUser('usuarioB@vigvita.com')).toBe(TOKEN_B1);
      expect(await getDeviceTokenForUser('usuarioC@vigvita.com')).toBeUndefined();

      // Rotación del token de A no altera el de B
      await saveDeviceTokenForUser('usuarioa@vigvita.com', TOKEN_A2);
      expect(await getDeviceTokenForUser('usuarioa@vigvita.com')).toBe(TOKEN_A2);
      expect(await getDeviceTokenForUser('usuarioB@vigvita.com')).toBe(TOKEN_B1);
    });

    it('serializa escrituras concurrentes de distintas cuentas sin perder ninguna entrada', async () => {
      setPlatformProp('OS', 'android');
      await Promise.all([
        saveDeviceTokenForUser('a@vigvita.com', TOKEN_A1),
        saveDeviceTokenForUser('b@vigvita.com', TOKEN_B1),
      ]);
      expect(await getDeviceTokenForUser('a@vigvita.com')).toBe(TOKEN_A1);
      expect(await getDeviceTokenForUser('b@vigvita.com')).toBe(TOKEN_B1);
    });

    it('ignora tokens inválidos al guardar y omite valores corruptos en storage', async () => {
      setPlatformProp('OS', 'ios');
      await saveDeviceTokenForUser('a@vigvita.com', 'not-64-hex');
      expect(AsyncStorage.setItem).not.toHaveBeenCalled();

      await AsyncStorage.setItem(
        DEVICE_TOKENS_STORAGE_KEY,
        JSON.stringify({ 'a@vigvita.com': 'corrupto', 'b@vigvita.com': TOKEN_B1 })
      );
      expect(await getDeviceTokenForUser('a@vigvita.com')).toBeUndefined();
      expect(await getDeviceTokenForUser('b@vigvita.com')).toBe(TOKEN_B1);
    });

    it('en Web guarda el secreto en localforage (igual que advisor_session) y NUNCA lo copia a window.localStorage', async () => {
      setPlatformProp('OS', 'web');
      const localStorageSetSpy = jest.fn();
      const origWindow = (global as any).window;

      Object.defineProperty(global, 'window', {
        value: {
          ...(origWindow || {}),
          localStorage: {
            getItem: jest.fn(() => null),
            setItem: localStorageSetSpy,
            removeItem: jest.fn(),
          },
        },
        configurable: true,
        writable: true,
      });

      try {
        await saveDeviceTokenForUser('web@vigvita.com', TOKEN_A1);
        expect(localforage.setItem).toHaveBeenCalledWith(
          DEVICE_TOKENS_STORAGE_KEY,
          expect.stringContaining(TOKEN_A1)
        );
        expect(localStorageSetSpy).not.toHaveBeenCalled();
        expect(await getDeviceTokenForUser('web@vigvita.com')).toBe(TOKEN_A1);
      } finally {
        if (origWindow === undefined) {
          delete (global as any).window;
        } else {
          Object.defineProperty(global, 'window', {
            value: origWindow,
            configurable: true,
            writable: true,
          });
        }
      }
    });
  });

  describe('cleanupLegacyDeviceId', () => {
    it('elimina vigadn_device_id heredado de v18 cuando existe y no llama removeItem si no existe', async () => {
      setPlatformProp('OS', 'ios');
      await cleanupLegacyDeviceId();
      expect(AsyncStorage.removeItem).not.toHaveBeenCalled();

      await AsyncStorage.setItem(LEGACY_DEVICE_ID_STORAGE_KEY, '123e4567-e89b-12d3-a456-426614174000');
      await cleanupLegacyDeviceId();
      expect(AsyncStorage.removeItem).toHaveBeenCalledWith(LEGACY_DEVICE_ID_STORAGE_KEY);
    });

    it('elimina vigadn_device_id heredado tanto de localforage como de window.localStorage en Web', async () => {
      setPlatformProp('OS', 'web');
      await localforage.setItem(LEGACY_DEVICE_ID_STORAGE_KEY, '123e4567-e89b-12d3-a456-426614174000');

      const removeSpy = jest.fn();
      const origWindow = (global as any).window;
      Object.defineProperty(global, 'window', {
        value: {
          ...(origWindow || {}),
          localStorage: {
            getItem: jest.fn(() => '123e4567-e89b-12d3-a456-426614174000'),
            setItem: jest.fn(),
            removeItem: removeSpy,
          },
        },
        configurable: true,
        writable: true,
      });

      try {
        await cleanupLegacyDeviceId();
        expect(localforage.removeItem).toHaveBeenCalledWith(LEGACY_DEVICE_ID_STORAGE_KEY);
        expect(removeSpy).toHaveBeenCalledWith(LEGACY_DEVICE_ID_STORAGE_KEY);
      } finally {
        if (origWindow === undefined) {
          delete (global as any).window;
        } else {
          Object.defineProperty(global, 'window', {
            value: origWindow,
            configurable: true,
            writable: true,
          });
        }
      }
    });

    it('es seguro frente a claves de prototipo (__proto__, constructor, toString)', async () => {
      setPlatformProp('OS', 'ios');
      await saveDeviceTokenForUser('normal@vigvita.com', TOKEN_A1);
      expect(await getDeviceTokenForUser('__proto__')).toBeUndefined();
      expect(await getDeviceTokenForUser('constructor')).toBeUndefined();
      expect(await getDeviceTokenForUser('toString')).toBeUndefined();
    });
  });

  describe('getAppVersion', () => {
    it('retorna la versión centralizada APP_VERSION dentro del límite de 32 caracteres', () => {
      const ver = getAppVersion();
      expect(ver).toBe(APP_VERSION);
      expect(ver.length).toBeGreaterThan(0);
      expect(ver.length).toBeLessThanOrEqual(MAX_APP_VERSION_CHARS);
    });
  });

  describe('getOsInfo', () => {
    it('detecta iPadOS e iOS con versión en plataforma iOS', async () => {
      setPlatformProp('OS', 'ios');
      setPlatformProp('isPad', true);
      setPlatformProp('Version', '18.2');
      expect(await getOsInfo()).toBe('iPadOS 18.2');

      setPlatformProp('isPad', false);
      setPlatformProp('Version', '17.6.1');
      expect(await getOsInfo()).toBe('iOS 17.6.1');
    });

    it('detecta Android usando Platform.constants.Release o mapeo de API level', async () => {
      setPlatformProp('OS', 'android');
      setPlatformProp('constants', { Release: '14' });
      setPlatformProp('Version', 34);
      expect(await getOsInfo()).toBe('Android 14');

      setPlatformProp('constants', {});
      setPlatformProp('Version', 35);
      expect(await getOsInfo()).toBe('Android 15');

      setPlatformProp('Version', 99);
      expect(await getOsInfo()).toBe('Android (API 99)');
    });

    it('distingue Windows 11 de Windows 10 y detecta macOS real mediante userAgentData en Web', async () => {
      setPlatformProp('OS', 'web');

      Object.defineProperty(global, 'navigator', {
        value: {
          userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
          userAgentData: {
            getHighEntropyValues: jest.fn(async () => ({
              platform: 'Windows',
              platformVersion: '15.0.0',
            })),
          },
        },
        configurable: true,
        writable: true,
      });
      expect(await getOsInfo()).toBe('Windows 11');

      Object.defineProperty(global, 'navigator', {
        value: {
          userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
          userAgentData: {
            getHighEntropyValues: jest.fn(async () => ({
              platform: 'Windows',
              platformVersion: '10.0.0',
            })),
          },
        },
        configurable: true,
        writable: true,
      });
      expect(await getOsInfo()).toBe('Windows 10');

      Object.defineProperty(global, 'navigator', {
        value: {
          userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
          userAgentData: {
            getHighEntropyValues: jest.fn(async () => ({
              platform: 'macOS',
              platformVersion: '15.1.0',
            })),
          },
        },
        configurable: true,
        writable: true,
      });
      expect(await getOsInfo()).toBe('macOS 15.1');
    });

    it('hace fallback a navigator.userAgent cuando userAgentData no está disponible o falla', async () => {
      setPlatformProp('OS', 'web');
      Object.defineProperty(global, 'navigator', {
        value: {
          userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6_1) AppleWebKit/605.1.15',
        },
        configurable: true,
        writable: true,
      });
      expect(await getOsInfo()).toBe('macOS 14.6.1');

      Object.defineProperty(global, 'navigator', {
        value: {
          userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
          userAgentData: {
            getHighEntropyValues: jest.fn(async () => {
              throw new Error('Blocked by policy');
            }),
          },
        },
        configurable: true,
        writable: true,
      });
      expect(await getOsInfo()).toBe('Windows 10');
    });

    it('recorta siempre a <= 50 caracteres y nunca retorna cadena vacía', async () => {
      setPlatformProp('OS', 'android');
      setPlatformProp('constants', { Release: '14-' + 'x'.repeat(80) });
      const os = await getOsInfo();
      expect(os.length).toBeLessThanOrEqual(MAX_OS_CHARS);
      expect(os.length).toBeGreaterThan(0);
    });
  });

  describe('getDeviceName', () => {
    it('lee Constants.deviceName en iOS y usa modelo/platform si deviceName es genérico', async () => {
      setPlatformProp('OS', 'ios');
      (Constants as any).deviceName = 'iPad de Carlos';
      (Constants as any).platform = { ios: { model: 'iPad Air' } };
      expect(await getDeviceName()).toBe('iPad de Carlos');

      (Constants as any).deviceName = 'iPad';
      expect(await getDeviceName()).toBe('iPad Air');

      (Constants as any).platform = { ios: { model: null, platform: 'iPad13,16' } };
      expect(await getDeviceName()).toBe('iPad13,16');
    });

    it('combina Brand y Model en Android sin duplicar marca y recorta a 100 caracteres', async () => {
      setPlatformProp('OS', 'android');
      (Constants as any).deviceName = '';
      setPlatformProp('constants', { Brand: 'Samsung', Model: 'SM-X200' });
      expect(await getDeviceName()).toBe('Samsung SM-X200');

      setPlatformProp('constants', { Brand: 'Samsung', Model: 'Samsung Galaxy Tab S9' });
      expect(await getDeviceName()).toBe('Samsung Galaxy Tab S9');

      (Constants as any).deviceName = 'Tablet-' + 'Z'.repeat(150);
      const name = await getDeviceName();
      expect(name?.length).toBeLessThanOrEqual(MAX_DEVICE_NAME_CHARS);
    });

    it('retorna undefined en Web para omitir el campo opcional en /api/login', async () => {
      setPlatformProp('OS', 'web');
      expect(await getDeviceName()).toBeUndefined();
    });
  });

  describe('getLoginDevicePayload y getAppReportDeviceMetadata (API v19)', () => {
    it('omite device_token si el usuario no tiene uno, nunca incluye device_id y aísla errores de storage', async () => {
      setPlatformProp('OS', 'ios');
      setPlatformProp('isPad', true);
      setPlatformProp('Version', '18.1');
      (Constants as any).deviceName = 'iPad Oficina';

      (AsyncStorage.getItem as jest.Mock).mockRejectedValueOnce(new Error('Storage failure'));

      const payload = await getLoginDevicePayload('nuevo@vigvita.com');
      expect(Object.keys(payload).every((k) => ['device_token', 'device_name', 'os', 'app_version'].includes(k))).toBe(true);
      expect((payload as any).device_id).toBeUndefined();
      expect(payload.device_token).toBeUndefined();
      expect(payload.device_name).toBe('iPad Oficina');
      expect(payload.os).toBe('iPadOS 18.1');
      expect(payload.app_version).toBe(APP_VERSION);
    });

    it('incluye device_token únicamente cuando existe para ese correo', async () => {
      setPlatformProp('OS', 'ios');
      await saveDeviceTokenForUser('asesor@vigvita.com', TOKEN_A1);

      const withToken = await getLoginDevicePayload('asesor@vigvita.com');
      expect(withToken.device_token).toBe(TOKEN_A1);
      expect((withToken as any).device_id).toBeUndefined();

      const otherUser = await getLoginDevicePayload('otro@vigvita.com');
      expect(otherUser.device_token).toBeUndefined();
    });

    it('getAppReportDeviceMetadata devuelve solo app_version y os (sin device_id ni device_token)', async () => {
      const meta = await getAppReportDeviceMetadata();
      expect(Object.keys(meta).sort()).toEqual(['app_version', 'os']);
      expect(meta.app_version.length).toBeGreaterThan(0);
      expect(meta.app_version.length).toBeLessThanOrEqual(MAX_APP_VERSION_CHARS);
      expect(meta.os.length).toBeGreaterThan(0);
      expect(meta.os.length).toBeLessThanOrEqual(MAX_OS_CHARS);
    });

    it('API v20 — getAppVersion cumple SemVer 2.0 estricto sin prefijo "v" y <= 32 chars (1.3.17)', () => {
      const ver = getAppVersion();
      expect(ver).toBe('1.3.17');
      expect(ver.startsWith('v')).toBe(false);
      expect(isValidSemverVersion(ver)).toBe(true);
      expect(isValidSemverVersion('0.0.1')).toBe(true);
      expect(isValidSemverVersion('1.3.17-beta.1')).toBe(true);
      expect(isValidSemverVersion('1.3.17-beta.1+5')).toBe(true);
      expect(isValidSemverVersion('1.3.17+build.001')).toBe(true);
      // Casos inválidos según SemVer 2.0 y API v20
      expect(isValidSemverVersion('v1.3.17')).toBe(false);
      expect(isValidSemverVersion('01.3.17')).toBe(false);
      expect(isValidSemverVersion('1.3')).toBe(false);
      expect(isValidSemverVersion('1.3.17-')).toBe(false);
      expect(isValidSemverVersion('1.3.17-..')).toBe(false);
      expect(isValidSemverVersion('1.3.17+.')).toBe(false);
      expect(isValidSemverVersion('1.3.17-' + 'a'.repeat(30))).toBe(false);
      expect(isValidSemverVersion(null)).toBe(false);
    });
  });
});
