// Jest Global Setup — Enhanced for Vigvita
// This file runs BEFORE every test suite.

// 1. Define __DEV__ (React Native global)
global.__DEV__ = true;


// 3. Mock AsyncStorage with in-memory implementation
const mockAsyncStorageStore = {};
const mockAsyncSetItem = async (key, value) => { mockAsyncStorageStore[key] = value; };
const mockAsyncGetItem = async (key) => mockAsyncStorageStore[key] ?? null;
const mockAsyncRemoveItem = async (key) => { delete mockAsyncStorageStore[key]; };
const mockAsyncClear = async () => { Object.keys(mockAsyncStorageStore).forEach(k => delete mockAsyncStorageStore[k]); };

jest.mock('@react-native-async-storage/async-storage', () => ({
  setItem: jest.fn((key, value) => mockAsyncSetItem(key, value)),
  getItem: jest.fn((key) => mockAsyncGetItem(key)),
  removeItem: jest.fn((key) => mockAsyncRemoveItem(key)),
  clear: jest.fn(() => mockAsyncClear()),
}));

// 4. Mock localforage with in-memory implementation
const mockLocalforageStore = {};
const mockLocalforageSetItem = async (key, value) => { mockLocalforageStore[key] = value; };
const mockLocalforageGetItem = async (key) => mockLocalforageStore[key] ?? null;
const mockLocalforageRemoveItem = async (key) => { delete mockLocalforageStore[key]; };
const mockLocalforageClear = async () => { Object.keys(mockLocalforageStore).forEach(k => delete mockLocalforageStore[k]); };

jest.mock('localforage', () => ({
  setItem: jest.fn((key, value) => mockLocalforageSetItem(key, value)),
  getItem: jest.fn((key) => mockLocalforageGetItem(key)),
  removeItem: jest.fn((key) => mockLocalforageRemoveItem(key)),
  clear: jest.fn(() => mockLocalforageClear()),
}));


// 5. Mock Alert & AppState on react-native directly
const RN = require('react-native');
if (RN.AppState) {
  RN.AppState.addEventListener = jest.fn(() => ({ remove: jest.fn() }));
  RN.AppState.removeEventListener = jest.fn();
  RN.AppState.currentState = 'active';
}
if (RN.Alert) {
  RN.Alert.alert = jest.fn();
}

// 6. Mock Logger
jest.mock('./utils/logger', () => ({
  sanitizeDiagnosticText: (text) =>
    !text
      ? ''
      : String(text)
          .replace(/Bearer\s+(?!\[REDACTED\])[^\s"',}\\`]+/gi, 'Bearer [REDACTED]')
          .replace(/"password"\s*:\s*"[^"]*"/gi, '"password":"[REDACTED]"')
          .replace(/\\"password\\"\s*:\s*\\"[^"\\]*\\"/gi, '\\"password\\":\\"[REDACTED]\\"')
          .replace(/"token"\s*:\s*"[^"]*"/gi, '"token":"[REDACTED]"')
          .replace(/\\"token\\"\s*:\s*\\"[^"\\]*\\"/gi, '\\"token\\":\\"[REDACTED]\\"')
          .replace(/"device_token"\s*:\s*"[^"]*"/gi, '"device_token":"[REDACTED]"')
          .replace(/\\"device_token\\"\s*:\s*\\"[^"\\]*\\"/gi, '\\"device_token\\":\\"[REDACTED]\\"'),
  Logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    getLogsFormatted: jest.fn(async () => ''),
    clearLogs: jest.fn(async () => {}),
  },
}));

// 8. Set API URL for tests
process.env.EXPO_PUBLIC_API_URL = 'https://test-api.vigvita.com';

// 9. Default global.fetch mock so unhandled network calls don't fail
global.fetch = jest.fn(async (url) => {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    json: async () => ({ success: true, access_expires_at: null }),
    text: async () => JSON.stringify({ success: true }),
    blob: async () => ({ size: 0, type: 'image/png' }),
    headers: new Map(),
  };
});

// 9. Helper to clear storage AND restore default storage implementations between tests
global.__clearTestStorage = () => {
  Object.keys(mockAsyncStorageStore).forEach(k => delete mockAsyncStorageStore[k]);
  Object.keys(mockLocalforageStore).forEach(k => delete mockLocalforageStore[k]);
  const asyncMock = require('@react-native-async-storage/async-storage');
  asyncMock.setItem.mockImplementation((key, value) => mockAsyncSetItem(key, value));
  asyncMock.getItem.mockImplementation((key) => mockAsyncGetItem(key));
  asyncMock.removeItem.mockImplementation((key) => mockAsyncRemoveItem(key));
  asyncMock.clear.mockImplementation(() => mockAsyncClear());
  const lfMock = require('localforage');
  lfMock.setItem.mockImplementation((key, value) => mockLocalforageSetItem(key, value));
  lfMock.getItem.mockImplementation((key) => mockLocalforageGetItem(key));
  lfMock.removeItem.mockImplementation((key) => mockLocalforageRemoveItem(key));
  lfMock.clear.mockImplementation(() => mockLocalforageClear());
};

// 10. Safe mock for jest.runAllTimers to avoid warnings when fake timers aren't active
if (typeof jest !== 'undefined') {
  jest.runAllTimers = () => {
    try {
      return jest.runOnlyPendingTimers();
    } catch {
      // Fake timers not active, no-op
    }
  };
}

// 11. Timer leak prevention — track and clear timeouts/intervals on teardown
const activeTimeouts = new Set();
const activeIntervals = new Set();
const origSetTimeout = global.setTimeout;
const origClearTimeout = global.clearTimeout;
const origSetInterval = global.setInterval;
const origClearInterval = global.clearInterval;

global.setTimeout = (fn, delay, ...args) => {
  const id = origSetTimeout((...inner) => {
    activeTimeouts.delete(id);
    fn(...inner);
  }, delay, ...args);
  activeTimeouts.add(id);
  return id;
};

global.clearTimeout = (id) => {
  activeTimeouts.delete(id);
  origClearTimeout(id);
};

global.setInterval = (fn, delay, ...args) => {
  const id = origSetInterval(fn, delay, ...args);
  activeIntervals.add(id);
  return id;
};

global.clearInterval = (id) => {
  activeIntervals.delete(id);
  origClearInterval(id);
};

afterEach(() => {
  activeTimeouts.forEach(id => origClearTimeout(id));
  activeTimeouts.clear();
  activeIntervals.forEach(id => origClearInterval(id));
  activeIntervals.clear();
});

// 12. Filter out intentional error test logs, React act warnings, and noisy logs
const originalConsoleError = console.error;
const originalConsoleWarn = console.warn;
const originalConsoleLog = console.log;

// Mute app console.log during test execution (keeps output readable)
console.log = () => {};

console.error = (...args) => {
  const msg = typeof args[0] === 'string' ? args[0] : (args[0]?.message || String(args[0] || ''));
  // Silence intentional errors produced by error-handling tests
  if (
    msg.includes('was not wrapped in act(...)') ||
    msg.includes('You are trying to `import` a file after the Jest environment has been torn down') ||
    msg.includes('Error al sincronizar:') ||
    msg.includes('Error from API:') ||
    msg.includes('Error al importar:') ||
    msg.includes('[SYNC-RESCUE]') ||
    msg.includes('Error al cargar clientes') ||
    msg.includes('Error parsing saved client') ||
    msg.includes('[LOGGER]') ||
    msg.includes('Simulated print failure') ||
    msg.includes('Error validando JSON:')
  ) {
    return;
  }
  originalConsoleError(...args);
};

console.warn = (...args) => {
  const msg = typeof args[0] === 'string' ? args[0] : '';
  if (
    msg.includes('A function to advance timers was called') ||
    msg.includes('Invalid style property') ||
    msg.includes('shadow* style props are deprecated') ||
    msg.includes('[SYNC-RESCUE]') ||
    msg.includes('Fallo al verificar access-status') ||
    msg.includes('Network auto-sync error') ||
    msg.includes('Init auto-sync error') ||
    msg.includes('[LOGGER]') ||
    msg.includes('Error cargando logo:')
  ) {
    return;
  }
  originalConsoleWarn(...args);
};
