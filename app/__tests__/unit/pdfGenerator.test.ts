/**
 * Unit Test: PDF Generator
 * 
 * Tests HTML generation, client vs advisor reports,
 * currency and data formatting, and safe file naming.
 */
import * as Print from 'expo-print';
import { shareAsync } from 'expo-sharing';
import { generatePDF } from '../../utils/pdfGenerator';
import { FIXTURES } from '../setup/testSetup';

// Mock expo modules
jest.mock('expo-print', () => ({
  printToFileAsync: jest.fn(async ({ html }: { html: string }) => ({
    uri: 'file:///mock/temp.pdf',
    numberOfPages: 3,
  })),
}));

jest.mock('expo-sharing', () => ({
  shareAsync: jest.fn(async () => {}),
}));

jest.mock('expo-asset', () => ({
  Asset: {
    fromModule: jest.fn(() => ({
      downloadAsync: jest.fn(async () => {}),
      uri: 'file:///mock/logo.png',
      localUri: 'file:///mock/logo.png',
    })),
  },
}));

jest.mock('expo-file-system', () => ({
  cacheDirectory: 'file:///mock/cache/',
  documentDirectory: 'file:///mock/documents/',
  readAsStringAsync: jest.fn(async () => 'base64dummy'),
  moveAsync: jest.fn(async () => {}),
}));

describe('PDF Generator Utility', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  const fullData = {
    ...FIXTURES.FULL_CLIENT_DATA(),
    nombreCliente: 'Juan Pérez García',
  };

  it('Genera reporte de tipo "cliente" invocando printToFileAsync y shareAsync', async () => {
    await generatePDF(fullData, 'cliente');

    expect(Print.printToFileAsync).toHaveBeenCalledTimes(1);
    const callArg = (Print.printToFileAsync as jest.Mock).mock.calls[0][0];
    
    // Validar que el HTML contenga datos esenciales
    expect(callArg.html).toContain('Juan Pérez García');
    expect(callArg.html).toContain('Análisis Integral Patrimonial');
    expect(callArg.html).toContain('REPORTE CLIENTE');
    expect(callArg.html).toContain('Unitec');
    expect(callArg.html).toContain('Carlitos');

    expect(shareAsync).toHaveBeenCalledTimes(1);
  });

  it('Genera reporte de tipo "asesor" con sección de referidos incluida', async () => {
    await generatePDF(fullData, 'asesor');

    expect(Print.printToFileAsync).toHaveBeenCalledTimes(1);
    const callArg = (Print.printToFileAsync as jest.Mock).mock.calls[0][0];

    expect(callArg.html).toContain('Pedro Gómez');
    expect(callArg.html).toContain('Laura Sánchez');
    expect(callArg.html).toContain('REPORTE INTERNO');
  });

  it('Sanitiza caracteres prohibidos en el nombre de archivo', async () => {
    const dataWithIllegalChars = {
      ...fullData,
      nombreCliente: 'Cliente/Con*Caracteres:Prohibidos?Y<Mas>',
    };

    await generatePDF(dataWithIllegalChars, 'cliente');

    expect(shareAsync).toHaveBeenCalledTimes(1);
    const shareCall = (shareAsync as jest.Mock).mock.calls[0];
    const fullPath = shareCall[0];
    const fileName = fullPath.split('/').pop();
    
    // No debe contener caracteres ilegales en el nombre de archivo
    expect(fileName).not.toContain('*');
    expect(fileName).not.toContain(':');
    expect(fileName).not.toContain('?');
    expect(fileName).not.toContain('<');
    expect(fileName).not.toContain('>');
  });

  it('Maneja datos incompletos con placeholders N/A sin crashear', async () => {
    const emptyData = {
      nombreCliente: 'Cliente Vacío',
      perfil: { dependientes: [] },
      hijos: [],
      jubilacion: {},
      activos: {},
      pasivos: {},
      seguros: {},
      ingresos: {},
      gastosBasicos: {},
      gastosVariables: {},
      fallecimiento: {},
      detalle: {},
      cita: {},
      referidos: [],
      notas: '',
      piramideLevels: [],
    };

    await expect(generatePDF(emptyData, 'cliente')).resolves.not.toThrow();
    expect(Print.printToFileAsync).toHaveBeenCalled();
  });

  it('Genera PDF en plataforma Web usando html2pdf.js', async () => {
    const { Platform } = require('react-native');
    const origPlatform = Platform.OS;
    Platform.OS = 'web';

    const mockSave = jest.fn().mockReturnValue(Promise.resolve());
    const mockFrom = jest.fn().mockReturnValue({ save: mockSave });
    const mockSet = jest.fn().mockReturnValue({ from: mockFrom });
    const mockHtml2Pdf = jest.fn().mockReturnValue({ set: mockSet });

    // Mock document.createElement and body methods
    const origCreateElement = global.document?.createElement;
    const origAppendChild = global.document?.body?.appendChild;
    const origRemoveChild = global.document?.body?.removeChild;

    const mockDiv = { innerHTML: '' };
    global.document = {
      createElement: jest.fn(() => mockDiv),
      body: {
        appendChild: jest.fn(),
        removeChild: jest.fn(),
      },
    } as any;

    jest.mock('html2pdf.js', () => mockHtml2Pdf, { virtual: true });

    try {
      await generatePDF(fullData, 'cliente');
      expect(global.document.createElement).toHaveBeenCalledWith('div');
      expect(mockHtml2Pdf).toHaveBeenCalled();
    } finally {
      Platform.OS = origPlatform;
      if (origCreateElement) {
        global.document.createElement = origCreateElement;
        global.document.body.appendChild = origAppendChild;
        global.document.body.removeChild = origRemoveChild;
      }
    }
  });

  it('Captura errores de generación y muestra alerta sin crashear la app', async () => {
    (Print.printToFileAsync as jest.Mock).mockRejectedValueOnce(new Error('Simulated print failure'));
    const origAlert = global.alert;
    global.alert = jest.fn();

    try {
      await generatePDF(fullData, 'cliente');
      expect(global.alert).toHaveBeenCalledWith('Error PDF');
    } finally {
      global.alert = origAlert;
    }
  });

  it('Excluye hijos con incluirAnalisis: false de Planeación Educativa pero los conserva en Dependientes (asesor)', async () => {
    const mixedData = {
      ...fullData,
      perfil: {
        ...fullData.perfil,
        dependientes: [
          { id: 'dep-1', nombre: 'Carlos Mayor', edad: '24', parentesco: 'Hijo(a)', notas: 'Ya graduado' },
          { id: 'dep-2', nombre: 'Sofía Pequeña', edad: '6', parentesco: 'Hijo(a)', notas: '' },
        ],
      },
      hijos: [
        { id: 'dep-1', nombre: 'Carlos Mayor', edad: '24', universidad: 'ITESM', yearsFaltantes: 0, costoProyectado: 999999, ahorroAnual: 999999, incluirAnalisis: false },
        { id: 'dep-2', nombre: 'Sofía Pequeña', edad: '6', universidad: 'UVM', yearsFaltantes: 12, costoProyectado: 600000, ahorroAnual: 50000, incluirAnalisis: true },
      ],
      totales: {
        educacionAnual: 1049999, // incluso si viniera sin filtrar, el generador recalcula solo activos
      },
    };

    await generatePDF(mixedData, 'asesor');

    const html = (Print.printToFileAsync as jest.Mock).mock.calls[0][0].html as string;

    // En 0. Perfil del Cliente -> Dependientes deben aparecer AMBOS
    const eduSectionIdx = html.indexOf('1. Planeación Educativa');
    const profileSection = html.slice(0, eduSectionIdx);
    const eduSection = html.slice(eduSectionIdx, html.indexOf('2. Proyección de Retiro'));

    expect(profileSection).toContain('Carlos Mayor');
    expect(profileSection).toContain('Sofía Pequeña');

    // En 1. Planeación Educativa debe aparecer SOLO Sofía y su total ($50,000.00)
    expect(eduSection).not.toContain('Carlos Mayor');
    expect(eduSection).not.toContain('999,999');
    expect(eduSection).toContain('Sofía Pequeña');
    expect(eduSection).toContain('50,000.00');
  });

  it('Muestra mensaje vacío y total $0.00 en Planeación Educativa cuando todos los hijos están deshabilitados', async () => {
    const allDisabledData = {
      ...fullData,
      hijos: [
        { id: 'dep-1', nombre: 'Carlos Mayor', edad: '24', universidad: 'ITESM', yearsFaltantes: 0, costoProyectado: 800000, ahorroAnual: 800000, incluirAnalisis: false },
      ],
      totales: { educacionAnual: 800000 },
    };

    await generatePDF(allDisabledData, 'cliente');

    const html = (Print.printToFileAsync as jest.Mock).mock.calls[0][0].html as string;
    const eduSection = html.slice(html.indexOf('1. Planeación Educativa'), html.indexOf('2. Proyección de Retiro'));

    expect(eduSection).not.toContain('Carlos Mayor');
    expect(eduSection).toContain('Sin hijos incluidos en el análisis educativo.');
    expect(eduSection).toContain('$0.00');
  });

  it('Previene DOM XSS escapando HTML/scripts inyectados en cliente, notas, dependientes, referidos y colores', async () => {
    const xssData = {
      ...fullData,
      nombreCliente: '<script>alert("xss")</script>Juan & "Amigos"',
      advisor: { nombre: '<b>Asesor</b>', email: 'asesor@vigvita.com' },
      perfil: {
        ...fullData.perfil,
        notaProteccion: '<img src=x onerror=alert(1)>',
        dependientes: [
          { id: 'd1', nombre: '<svg onload=alert(2)>', edad: '5', parentesco: 'Hijo', notas: '<iframe src="evil">' },
        ],
      },
      referidos: [
        { id: 'r1', nombre: '<script>steal()</script>', ocupacion: 'Dev', edad: '30', grupoFamiliar: 'Fam', telefono: '555', entorno: 'Familiar' },
      ],
      piramideLevels: [
        { id: 'custom', label: '<img onerror=pwn>', color: 'red; background:url(javascript:alert(1))' },
      ],
    };

    await generatePDF(xssData, 'asesor');
    const html = (Print.printToFileAsync as jest.Mock).mock.calls[0][0].html as string;

    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<svg onload');
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('javascript:alert');
    expect(html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    expect(html).toContain('background-color: #2665ad;');
  });

  it('Aplica marca de agua forense y pie confidencial SOLO en reporte interno (asesor) y pie limpio en reporte cliente', async () => {
    const withAdvisor = {
      ...fullData,
      advisor: { nombre: 'Ana López', email: 'ana@vigvita.com' },
    };

    await generatePDF(withAdvisor, 'asesor');
    const htmlAsesor = (Print.printToFileAsync as jest.Mock).mock.calls[0][0].html as string;
    expect(htmlAsesor).toContain('internal-watermark-layer');
    expect(htmlAsesor).toContain('USO INTERNO');
    expect(htmlAsesor).toContain('Ana López (ana@vigvita.com)');
    expect(htmlAsesor).toContain('Uso interno confidencial');

    await generatePDF(withAdvisor, 'cliente');
    const htmlCliente = (Print.printToFileAsync as jest.Mock).mock.calls[1][0].html as string;
    expect(htmlCliente).not.toContain('<div class="internal-watermark-layer"');
    expect(htmlCliente).not.toContain('Uso interno confidencial');
    expect(htmlCliente).toContain('Documento informativo elaborado por Ana López');
  });
});
