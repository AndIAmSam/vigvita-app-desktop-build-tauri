/**
 * Unit Test: Logger Service
 * 
 * Tests logging levels, password & token sanitization,
 * log history trimming, formatted output, and storage persistence.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

describe('Logger Service', () => {
  let Logger: any;

  beforeEach(() => {
    // Obtain real Logger instance
    const mod = jest.requireActual('../../utils/logger');
    Logger = mod.Logger;
    jest.clearAllMocks();
  });

  afterEach(async () => {
    await Logger.clearLogs();
  });

  it('Registra logs de nivel INFO, WARN y ERROR', async () => {
    Logger.info('Mensaje informativo', { user: 'test' });
    Logger.warn('Advertencia leve', { code: 123 });
    Logger.error('Error crítico', new Error('Fallo de red'));

    const formatted = await Logger.getLogsFormatted();
    expect(formatted).toContain('[INFO] Mensaje informativo');
    expect(formatted).toContain('[WARN] Advertencia leve');
    expect(formatted).toContain('[ERROR] Error crítico');
  });

  it('Sanitiza contraseñas en los detalles', async () => {
    Logger.info('Intento de login', {
      email: 'admin@vigvita.com',
      password: 'SuperSecretPassword123!',
    });

    const formatted = await Logger.getLogsFormatted();
    expect(formatted).not.toContain('SuperSecretPassword123!');
    expect(formatted).toContain('"password":"[REDACTED]"');
  });

  it('Sanitiza tokens Bearer en los detalles', async () => {
    Logger.info('Request API', {
      headers: {
        Authorization: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.tokenpayload.signature',
      }
    });

    const formatted = await Logger.getLogsFormatted();
    expect(formatted).not.toContain('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9');
    expect(formatted).toContain('Bearer [REDACTED]');
  });

  it('Sanitiza objetos Error extrayendo nombre y mensaje', async () => {
    const error = new Error('Conexión rechazada');
    Logger.error('Fallo HTTP', error);

    const formatted = await Logger.getLogsFormatted();
    expect(formatted).toContain('Conexión rechazada');
  });

  it('Maneja objetos no serializables con gracia', async () => {
    const circular: any = {};
    circular.self = circular;

    // No debe lanzar excepción
    expect(() => {
      Logger.info('Objeto circular', circular);
    }).not.toThrow();
  });

  it('clearLogs vacía la memoria y storage', async () => {
    Logger.info('Log que será borrado');
    await Logger.clearLogs();

    const formatted = await Logger.getLogsFormatted();
    expect(formatted).toBe('');
    expect(AsyncStorage.removeItem).toHaveBeenCalledWith('vigadn_app_logs');
  });

  it('Formatea los logs en orden cronológico (más antiguo primero)', async () => {
    Logger.info('Primero');
    Logger.info('Segundo');
    Logger.info('Tercero');

    const formatted = await Logger.getLogsFormatted();
    const pos1 = formatted.indexOf('Primero');
    const pos2 = formatted.indexOf('Segundo');
    const pos3 = formatted.indexOf('Tercero');

    expect(pos1).toBeLessThan(pos2);
    expect(pos2).toBeLessThan(pos3);
  });

  it('Limita los logs a MAX_LOGS (1000) descartando los más antiguos', async () => {
    // Insertamos 1010 logs
    for (let i = 0; i < 1010; i++) {
      Logger.info(`BatchItem ${i}`);
    }

    const formatted = await Logger.getLogsFormatted();
    // Debe contener el log reciente 1009
    expect(formatted).toContain('BatchItem 1009');
    // El primer log (BatchItem 0) debe haber sido descartado
    expect(formatted).not.toContain('BatchItem 0\n');
  });

  it('Persiste y borra logs usando localforage en plataforma Web', async () => {
    const { Platform } = require('react-native');
    const localforage = require('localforage');
    const origPlatform = Platform.OS;
    Platform.OS = 'web';

    try {
      Logger.info('Web log entry');
      await Logger.clearLogs();
      expect(localforage.removeItem).toHaveBeenCalledWith('vigadn_app_logs');
    } finally {
      Platform.OS = origPlatform;
    }
  });

  it('sanitizeDiagnosticText redacta tokens Bearer opacos, JWT, password, token y device_token en JSON', () => {
    const { sanitizeDiagnosticText } = jest.requireActual('../../utils/logger');
    const devTok = 'a'.repeat(64);
    const raw =
      `Authorization: Bearer opaque-session-token-99999 {"token":"secret-tok-123","password":"MyPassword!","device_token":"${devTok}"}`;
    const clean = sanitizeDiagnosticText(raw);
    expect(clean).not.toContain('opaque-session-token-99999');
    expect(clean).not.toContain('secret-tok-123');
    expect(clean).not.toContain('MyPassword!');
    expect(clean).not.toContain(devTok);
    expect(clean).toContain('Bearer [REDACTED]');
    expect(clean).toContain('"token":"[REDACTED]"');
    expect(clean).toContain('"password":"[REDACTED]"');
    expect(clean).toContain('"device_token":"[REDACTED]"');
  });

  it('Redacta secretos tanto cuando details es string JSON como cuando viene JSON serializado anidado', async () => {
    const devTok = 'c'.repeat(64);
    Logger.warn('String JSON crudo', `{"password":"P1","token":"T1","device_token":"${devTok}"}`);
    Logger.error('Objeto con body serializado', {
      rawBody: JSON.stringify({ password: 'P2', token: 'T2', device_token: devTok }),
    });

    const formatted = await Logger.getLogsFormatted();
    expect(formatted).not.toContain('P1');
    expect(formatted).not.toContain('P2');
    expect(formatted).not.toContain('T1');
    expect(formatted).not.toContain('T2');
    expect(formatted).not.toContain(devTok);
    expect(formatted).toContain('[REDACTED]');
  });

  it('Preserva eventos registrados durante el arranque antes de finalizar init()', async () => {
    const storedEntry = [
      { timestamp: '2026-12-01T10:00:00.000Z', level: 'INFO', message: 'Evento previo en disco' },
    ];
    let resolveGetItem!: (val: string | null) => void;
    (AsyncStorage.getItem as jest.Mock).mockImplementationOnce(
      () => new Promise<string | null>((resolve) => { resolveGetItem = resolve; })
    );

    // Aislar instancia nueva para simular arranque frío
    let FreshLogger: any;
    jest.isolateModules(() => {
      FreshLogger = jest.requireActual('../../utils/logger').Logger;
    });

    FreshLogger.error('Crash temprano de arranque');
    resolveGetItem(JSON.stringify(storedEntry));

    const formatted = await FreshLogger.getLogsFormatted();
    expect(formatted).toContain('Evento previo en disco');
    expect(formatted).toContain('Crash temprano de arranque');
  });

  it('NO duplica logs almacenados si init() y getLogsFormatted() corren concurrentemente', async () => {
    const storedEntry = [
      { timestamp: '2026-12-01T10:00:00.000Z', level: 'INFO', message: 'Unico evento en disco' },
    ];
    let resolveGetItem!: (val: string | null) => void;
    (AsyncStorage.getItem as jest.Mock).mockImplementationOnce(
      () => new Promise<string | null>((resolve) => { resolveGetItem = resolve; })
    );

    let FreshLogger: any;
    jest.isolateModules(() => {
      FreshLogger = jest.requireActual('../../utils/logger').Logger;
    });

    // Disparar dos lecturas mientras el init() del constructor aún está pendiente
    const p1 = FreshLogger.getLogsFormatted();
    const p2 = FreshLogger.getLogsFormatted();
    resolveGetItem(JSON.stringify(storedEntry));

    const [f1, f2] = await Promise.all([p1, p2]);
    expect(f1).toBe(f2);
    const occurrences = (f1.match(/Unico evento en disco/g) || []).length;
    expect(occurrences).toBe(1);
  });

  it('Sigue persistiendo nuevos logs aunque el storage inicial tuviera JSON corrupto', async () => {
    (AsyncStorage.getItem as jest.Mock).mockResolvedValueOnce('{corrupted-json');

    let FreshLogger: any;
    jest.isolateModules(() => {
      FreshLogger = jest.requireActual('../../utils/logger').Logger;
    });

    await FreshLogger.getLogsFormatted();
    FreshLogger.info('Nuevo evento tras recuperación');
    expect(AsyncStorage.setItem).toHaveBeenCalledWith(
      'vigadn_app_logs',
      expect.stringContaining('Nuevo evento tras recuperación')
    );
  });

  it('API v20 — sanitizeDiagnosticText redacta firmas/tokens en URLs temporales de descarga (AWS/R2/GCS/HTML/JSON) sin corromper parámetros normales', async () => {
    const { sanitizeDiagnosticText } = jest.requireActual('../../utils/logger');
    const raw =
      'Redirect 302 (https://cdn.example.com/vigadn.msi?X-Amz-Credential=AKIASECRET&X-Amz-Signature=deadbeef999&X-Amz-Security-Token=sess123) ' +
      'gcs https://storage.googleapis.com/b/f?X-Goog-Credential=gcscred&amp;X-Goog-Signature=gcssig456 ' +
      'escaped https://panel.vigvita.com.mx/d?a=1\\u0026t=escapedTok789 ' +
      'legacy https://panel.vigvita.com.mx/app/d/u.json?t=oldSecretToken ' +
      'check https://panel.vigvita.com.mx/api/app-update?target=windows&arch=x86_64&bundle_type=nsis&current_version=1.3.17&api=true';

    const clean = sanitizeDiagnosticText(raw);
    expect(clean).not.toContain('AKIASECRET');
    expect(clean).not.toContain('deadbeef999');
    expect(clean).not.toContain('sess123');
    expect(clean).not.toContain('gcscred');
    expect(clean).not.toContain('gcssig456');
    expect(clean).not.toContain('escapedTok789');
    expect(clean).not.toContain('oldSecretToken');
    expect(clean).toContain('(https://cdn.example.com/vigadn.msi?X-Amz-Credential=[REDACTED]&X-Amz-Signature=[REDACTED]&X-Amz-Security-Token=[REDACTED])');
    expect(clean).toContain('X-Goog-Credential=[REDACTED]&amp;X-Goog-Signature=[REDACTED]');
    expect(clean).toContain('\\u0026t=[REDACTED]');
    expect(clean).toContain('?t=[REDACTED]');
    // Parámetros legítimos de API v20 permanecen intactos (especialmente `target=`, que inicia con `t`)
    expect(clean).toContain('target=windows&arch=x86_64&bundle_type=nsis&current_version=1.3.17&api=true');

    // También debe sanitizar secretos presentes directamente en el `message` (no solo en `details`)
    Logger.error('Fallo descargando https://cdn.example.com/app.msi?X-Amz-Signature=msgSecret999 con Bearer msgBearer888');
    const formatted = await Logger.getLogsFormatted();
    expect(formatted).not.toContain('msgSecret999');
    expect(formatted).not.toContain('msgBearer888');
    expect(formatted).toContain('X-Amz-Signature=[REDACTED]');
    expect(formatted).toContain('Bearer [REDACTED]');
  });
});
