#!/usr/bin/env node
/**
 * Build endurecido de producción para entrega al empaquetador de escritorio (Tauri).
 *
 * Responsabilidades:
 * 1. Exportar el bundle web SPA (`output: "single"`) con NODE_ENV=production y sin source maps.
 * 2. Verificar que no existan archivos `.map`, rutas legacy pre-renderizadas ni rastros de DEV-MODE.
 * 3. Aplicar ofuscación conservadora (compatible con React 19 / Reanimated / html2pdf) salvo que
 *    se pase `--no-obfuscate`, y validar sintácticamente cada archivo JS resultante con `vm.Script`.
 *
 * Uso:
 *   npm run build:desktop                 # Export + auditoría + ofuscación conservadora
 *   node scripts/build-desktop.js --no-obfuscate
 *   npm run verify:desktop                # Solo auditoría de seguridad sobre dist/
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { execFileSync } = require("child_process");

const ROOT_DIR = path.resolve(__dirname, "..");
const args = process.argv.slice(2);
const verifyOnly = args.includes("--verify-only");
const skipObfuscate = args.includes("--no-obfuscate");

const outDirIdx = args.indexOf("--output-dir");
const OUTPUT_DIR_NAME =
  outDirIdx !== -1 && args[outDirIdx + 1] ? args[outDirIdx + 1] : "dist";
const DIST_DIR = path.resolve(ROOT_DIR, OUTPUT_DIR_NAME);

const FORBIDDEN_JS_PATTERNS = [
  { label: "DEV-MODE bypass", regex: /DEV-MODE/ },
  { label: "dev-fake-token", regex: /dev-fake-token/ },
  { label: "Botón ENTRAR MODO DEV", regex: /ENTRAR MODO DEV/ },
  { label: "Modal Modo Desarrollador", regex: /Modo Desarrollador/ },
  { label: "Manual técnico legacy (docs.tsx)", regex: /Gu[ií]a Oficial de VigVita/ },
  { label: "Exportación JSON respaldo legacy", regex: /respaldo_vigvita_/ },
  { label: "Botón Simular Off (8-tablero-old)", regex: /Simular Off/ },
  { label: "Referencia a sourceMappingURL", regex: /sourceMappingURL/ },
];

const FORBIDDEN_HTML_FILES = new Set([
  "docs.html",
  "help-menu.html",
  "animated-index.html",
  "modal.html",
  "8-tablero-old.html",
]);

function walkFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

function runExpoExport() {
  if (fs.existsSync(DIST_DIR)) {
    fs.rmSync(DIST_DIR, { recursive: true, force: true });
  }

  console.log(`[build:desktop] Exportando bundle web de producción en "${OUTPUT_DIR_NAME}"...`);
  const npxBin = process.platform === "win32" ? "npx.cmd" : "npx";
  execFileSync(
    npxBin,
    ["expo", "export", "-p", "web", "--clear", "--output-dir", OUTPUT_DIR_NAME],
    {
      cwd: ROOT_DIR,
      stdio: "inherit",
      env: {
        ...process.env,
        NODE_ENV: "production",
        BABEL_ENV: "production",
        EXPO_NO_TELEMETRY: "1",
      },
    }
  );
}

function stripSourceMapComments(jsFiles) {
  for (const file of jsFiles) {
    const raw = fs.readFileSync(file, "utf8");
    const cleaned = raw.replace(/\/\/[#@]\s*sourceMappingURL=.*$/gm, "").trimEnd() + "\n";
    if (cleaned !== raw) {
      fs.writeFileSync(file, cleaned, "utf8");
    }
  }
}

function hardenIndexHtml() {
  const indexHtmlPath = path.join(DIST_DIR, "index.html");
  if (!fs.existsSync(indexHtmlPath)) return;
  let html = fs.readFileSync(indexHtmlPath, "utf8");
  const securityMetas =
    '<meta name="referrer" content="no-referrer" />\n    <meta http-equiv="X-Content-Type-Options" content="nosniff" />';
  if (!html.includes('name="referrer"')) {
    html = html.replace("</head>", `    ${securityMetas}\n  </head>`);
  }
  html = html.replace(/<title>vigvita-app<\/title>/i, "<title>VigADN</title>");
  fs.writeFileSync(indexHtmlPath, html, "utf8");
}

function runSecurityAudit(stageLabel) {
  const allFiles = walkFiles(DIST_DIR);
  if (allFiles.length === 0) {
    throw new Error(`[build:desktop] Directorio "${DIST_DIR}" vacío o inexistente.`);
  }

  const indexHtml = path.join(DIST_DIR, "index.html");
  if (!fs.existsSync(indexHtml)) {
    throw new Error(`[build:desktop] Falta index.html en "${DIST_DIR}".`);
  }

  const mapFiles = allFiles.filter((f) => f.endsWith(".map"));
  if (mapFiles.length > 0) {
    throw new Error(
      `[build:desktop] (${stageLabel}) Se encontraron source maps prohibidos: ${mapFiles.join(", ")}`
    );
  }

  const leakedHtml = allFiles
    .filter((f) => FORBIDDEN_HTML_FILES.has(path.basename(f)))
    .map((f) => path.relative(DIST_DIR, f));
  if (leakedHtml.length > 0) {
    throw new Error(
      `[build:desktop] (${stageLabel}) Se encontraron archivos HTML legacy prohibidos: ${leakedHtml.join(", ")}`
    );
  }

  const jsFiles = allFiles.filter((f) => f.endsWith(".js"));
  if (jsFiles.length === 0) {
    throw new Error(`[build:desktop] (${stageLabel}) No se encontraron archivos .js en "${DIST_DIR}".`);
  }

  const violations = [];
  for (const file of jsFiles) {
    const content = fs.readFileSync(file, "utf8");
    const rel = path.relative(DIST_DIR, file);
    for (const rule of FORBIDDEN_JS_PATTERNS) {
      if (rule.regex.test(content)) {
        violations.push(`${rel}: ${rule.label}`);
      }
    }
  }

  if (violations.length > 0) {
    throw new Error(
      `[build:desktop] (${stageLabel}) Falló la auditoría de seguridad:\n  - ${violations.join("\n  - ")}`
    );
  }

  // Validación sintáctica de cada bundle JS (no ejecuta código)
  for (const file of jsFiles) {
    const content = fs.readFileSync(file, "utf8");
    try {
      new vm.Script(content, { filename: path.basename(file) });
    } catch (err) {
      throw new Error(
        `[build:desktop] (${stageLabel}) Error de sintaxis JS en ${path.relative(DIST_DIR, file)}: ${err.message}`
      );
    }
  }

  const totalJsBytes = jsFiles.reduce((acc, f) => acc + fs.statSync(f).size, 0);
  console.log(
    `[build:desktop] Auditoría (${stageLabel}) OK — ${jsFiles.length} archivo(s) JS (${(totalJsBytes / 1024).toFixed(1)} KiB), 0 .map, 0 fugas.`
  );
  return jsFiles;
}

function obfuscateBundles(jsFiles) {
  let JavaScriptObfuscator;
  try {
    JavaScriptObfuscator = require("javascript-obfuscator");
  } catch {
    throw new Error(
      "[build:desktop] Falta la dependencia dev 'javascript-obfuscator'. Instálala con: npm install --save-dev javascript-obfuscator (o usa --no-obfuscate para diagnóstico)."
    );
  }

  // Perfil conservador: protege literales y dificulta lectura directa sin romper React 19 / Reanimated
  // ni disparar falsos positivos típicos de ofuscación agresiva en antivirus de Windows.
  const obfuscatorOptions = {
    compact: true,
    controlFlowFlattening: false,
    deadCodeInjection: false,
    debugProtection: false,
    disableConsoleOutput: false,
    identifierNamesGenerator: "hexadecimal",
    renameGlobals: false,
    renameProperties: false,
    rotateStringArray: true,
    selfDefending: false,
    shuffleStringArray: true,
    splitStrings: true,
    splitStringsChunkLength: 12,
    stringArray: true,
    stringArrayEncoding: ["base64"],
    stringArrayThreshold: 0.75,
    unicodeEscapeSequence: false,
  };

  console.log(`[build:desktop] Aplicando ofuscación conservadora a ${jsFiles.length} bundle(s) JS...`);
  for (const file of jsFiles) {
    const before = fs.readFileSync(file, "utf8");
    const result = JavaScriptObfuscator.obfuscate(before, obfuscatorOptions);
    const obfuscatedCode = result.getObfuscatedCode();
    fs.writeFileSync(file, obfuscatedCode, "utf8");
    const rel = path.relative(DIST_DIR, file);
    console.log(
      `  • ${rel}: ${(before.length / 1024).toFixed(1)} KiB -> ${(obfuscatedCode.length / 1024).toFixed(1)} KiB`
    );
  }
}

function main() {
  if (!verifyOnly) {
    runExpoExport();
    // Remover cualquier .map o comentario sourceMappingURL residual
    const allFiles = walkFiles(DIST_DIR);
    for (const file of allFiles) {
      if (file.endsWith(".map")) {
        fs.unlinkSync(file);
      }
    }
    stripSourceMapComments(allFiles.filter((f) => f.endsWith(".js")));
    hardenIndexHtml();
  }

  const jsFiles = runSecurityAudit("pre-ofuscación");

  if (!verifyOnly && !skipObfuscate) {
    obfuscateBundles(jsFiles);
    runSecurityAudit("post-ofuscación");
  } else if (skipObfuscate) {
    console.log("[build:desktop] Ofuscación omitida por bandera --no-obfuscate.");
  }

  console.log("[build:desktop] Build de escritorio listo para entregar a Tauri.");
}

try {
  main();
} catch (err) {
  console.error(err.message || err);
  process.exit(1);
}
