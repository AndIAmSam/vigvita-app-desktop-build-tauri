/**
 * Unit Test: Device Info & Persistent Device ID (VigADN Desktop API v18)
 */
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import localforage from 'localforage';
import Constants from 'expo-constants';
import {
  DEVICE_ID_STORAGE_KEY,
  MAX_APP_VERSION_CHARS,
  MAX_DEVICE_NAME_CHARS,
  MAX_OS_CHARS,
  getOrCreateDeviceId,
  getAppVersion,
  getOsInfo,
  getDeviceName,
  getLoginDevicePayload,
  getAppReportDeviceMetadata,
  _resetDeviceInfoCacheForTests,
} from '../../utils/deviceInfo';
import { APP_VERSION } from '../../constants/AppInfo';
import { isValidUuid } from '../../utils/utf8';

describe('Device Info & Persistent Device ID (API Desktop v18)', () => {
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

  describe('getOrCreateDeviceId', () => {
    it('genera un UUID v4 válido la primera vez, lo persiste y reutiliza siempre el mismo', async () => {
      setPlatformProp('OS', 'ios');
      const first = await getOrCreateDeviceId();
      expect(isValidUuid(first)).toBe(true);
      expect(AsyncStorage.setItem).toHaveBeenCalledWith(DEVICE_ID_STORAGE_KEY, first);

      // Simular reinicio de la app (caché en memoria vacío, storage conserva el UUID)
      _resetDeviceInfoCacheForTests();
      const second = await getOrCreateDeviceId();
      expect(second).toBe(first);
    });

    it('deduplica llamadas concurrentes generando un único UUID', async () => {
      setPlatformProp('OS', 'android');
      const [id1, id2, id3] = await Promise.all([
        getOrCreateDeviceId(),
        getOrCreateDeviceId(),
        getOrCreateDeviceId(),
      ]);
      expect(id1).toBe(id2);
      expect(id2).toBe(id3);
      expect(isValidUuid(id1)).toBe(true);
    });

    it('autorrepara si el valor guardado en storage está corrupto o no es UUID', async () => {
      setPlatformProp('OS', 'ios');
      await AsyncStorage.setItem(DEVICE_ID_STORAGE_KEY, 'not-a-valid-uuid');
      const healed = await getOrCreateDeviceId();
      expect(isValidUuid(healed)).toBe(true);
      expect(healed).not.toBe('not-a-valid-uuid');
      expect(AsyncStorage.setItem).toHaveBeenLastCalledWith(DEVICE_ID_STORAGE_KEY, healed);
    });

    it('persiste y recupera device_id usando localforage en Web', async () => {
      setPlatformProp('OS', 'web');
      const webId = await getOrCreateDeviceId();
      expect(isValidUuid(webId)).toBe(true);
      expect(localforage.setItem).toHaveBeenCalledWith(DEVICE_ID_STORAGE_KEY, webId);

      _resetDeviceInfoCacheForTests();
      const reloaded = await getOrCreateDeviceId();
      expect(reloaded).toBe(webId);
    });

    it('recupera device_id desde window.localStorage si localforage retorna null en Web', async () => {
      setPlatformProp('OS', 'web');
      const existingUuid = '550e8400-e29b-41d4-a716-446655440000';
      const origWindow = (global as any).window;
      const store: Record<string, string> = { [DEVICE_ID_STORAGE_KEY]: existingUuid };

      Object.defineProperty(global, 'window', {
        value: {
          ...(origWindow || {}),
          localStorage: {
            getItem: (k: string) => store[k] ?? null,
            setItem: (k: string, v: string) => { store[k] = v; },
          },
        },
        configurable: true,
        writable: true,
      });

      try {
        const recovered = await getOrCreateDeviceId();
        expect(recovered).toBe(existingUuid);
        expect(localforage.setItem).toHaveBeenCalledWith(DEVICE_ID_STORAGE_KEY, existingUuid);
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
    it('lee Constants.deviceName en iOS y usa modelo si deviceName es genérico', async () => {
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

  describe('getLoginDevicePayload y getAppReportDeviceMetadata', () => {
    it('arma solo claves permitidas y no falla aunque AsyncStorage lance excepción', async () => {
      setPlatformProp('OS', 'ios');
      setPlatformProp('isPad', true);
      setPlatformProp('Version', '18.1');
      (Constants as any).deviceName = 'iPad Oficina';

      (AsyncStorage.getItem as jest.Mock).mockRejectedValueOnce(new Error('Storage failure'));
      (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(new Error('Storage failure'));

      const payload = await getLoginDevicePayload();
      expect(Object.keys(payload).every((k) => ['device_id', 'device_name', 'os', 'app_version'].includes(k))).toBe(true);
      expect(isValidUuid(payload.device_id)).toBe(true);
      expect(payload.device_name).toBe('iPad Oficina');
      expect(payload.os).toBe('iPadOS 18.1');
      expect(payload.app_version).toBe(APP_VERSION);
    });

    it('getAppReportDeviceMetadata garantiza app_version y os obligatorios no vacíos', async () => {
      const meta = await getAppReportDeviceMetadata();
      expect(meta.app_version.length).toBeGreaterThan(0);
      expect(meta.app_version.length).toBeLessThanOrEqual(MAX_APP_VERSION_CHARS);
      expect(meta.os.length).toBeGreaterThan(0);
      expect(meta.os.length).toBeLessThanOrEqual(MAX_OS_CHARS);
      expect(isValidUuid(meta.device_id)).toBe(true);
    });
  });
});
