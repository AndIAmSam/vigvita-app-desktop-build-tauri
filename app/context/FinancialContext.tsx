import React, {
  createContext,
  useState,
  useContext,
  ReactNode,
  useEffect,
  useRef,
} from "react";
import { Modal, View, Text, TouchableOpacity, StyleSheet, Alert, Platform, AppState } from "react-native";
import { Logger } from "../utils/logger";
import { LISTA_UNIVERSIDADES, getCostoUniversidad } from "../constants/UniversityData";
import {
  getUtf8ByteLength,
  truncateToUtf8Bytes,
  isValidUuid,
  parseIntSafe,
  parseFloatSafe,
  toSafeString,
} from "../utils/utf8";
import {
  apiFetch,
  safeReadResponseBody,
  isProfilesNewAuthFailure,
  parse422Error,
  SAFE_BATCH_BODY_BYTES,
  MAX_REQUEST_BODY_BYTES,
} from "../utils/apiClient";
import {
  saveDeviceTokenForUser,
  cleanupLegacyDeviceId,
  getAppVersion,
  getLoginDevicePayload,
  getAppReportDeviceMetadata,
} from "../utils/deviceInfo";
import {
  buildAppReportPayload,
  sendAppReportRequest,
  AppReportResult,
} from "../utils/appReports";
import {
  appStorage,
  secureStorage,
  verifySessionWithTauri,
  syncUpdaterSessionWithTauri,
  clearUpdaterSessionWithTauri,
  wipeNativeStorage,
  getAccountStorageHash,
  getPendingClientsKeyForAccount,
  parseServerDateHeaderMs,
  recordMonotonicTimestamp,
  evaluateOfflineWindow,
  CLIENTS_DB_OWNER_KEY,
} from "../utils/secureBridge";

const storage = appStorage;

// Bypass DEV estrictamente aislado a entornos de desarrollo/pruebas (__DEV__ === true).
// En compilaciones de producción, Metro reemplaza `__DEV__` por `false` y Terser elimina por completo las ramas DEV.
const isDevModeAdvisor = (adv?: { id?: string; token?: string } | null): boolean =>
  Boolean(__DEV__ && adv && adv.id === "DEV-MODE");

const isForbiddenDevPayload = (adv?: { id?: string; token?: string } | null): boolean =>
  Boolean(
    !__DEV__ &&
      adv &&
      ((typeof adv.id === "string" && adv.id.toUpperCase().startsWith("DEV-")) ||
        (typeof adv.token === "string" && adv.token.toLowerCase().startsWith("dev-")))
  );

// --- SEGURIDAD: CONTROL DE VERSIÓN DE SESIONES ---
// Incrementar (+1) para forzar re-autenticación limpia de todas las sesiones previas.
// v3: ventana offline máxima de 24h, protección anti-clock-rollback y persistencia de accessExpiresAt.
export const APP_SESSION_VERSION = 3;

export type LogoutReason = "manual" | "revoked" | "expired";

// ==========================================
// 1. DEFINICIÓN DE INTERFACES (ACTUALIZADAS)
// ==========================================

export type SyncStatus = "synced" | "syncing" | "pending" | "error";

// --- NUEVA: INTERFAZ DEL ASESOR (USUARIO) ---
export interface Advisor {
  id: string;
  nombre: string;
  email: string;
  token: string;
  training?: boolean;
  isLider?: boolean;
  isAdmin?: boolean;
  redirect?: string;
  canSendReports?: boolean;
}

// Prefijos de redirección correspondientes a roles exclusivos de panel web
// que NO están entre los 5 roles habilitados en POST /api/app-reports y GET /api/app-update (API Desktop v20).
const DISALLOWED_APP_REPORT_REDIRECT_PREFIXES = [
  "/sysadmin",
  "/hr",
  "/human-resources",
  "/operations",
  "/billing",
  "/bi",
  "/business-intelligence",
];

const isRedirectAllowedForAppReports = (
  redirectPath: string,
  isTrainingUser: boolean,
  isLeaderUser: boolean
): boolean => {
  // SuperAdmin, TeamLeader, Advisor_Trainee y Training siempre están autorizados en v20
  if (isTrainingUser || isLeaderUser) return true;
  if (!redirectPath) return true;
  return !DISALLOWED_APP_REPORT_REDIRECT_PREFIXES.some(
    (prefix) => redirectPath === prefix || redirectPath.startsWith(`${prefix}/`)
  );
};

const isAdvisorAllowedForUpdater = (user?: Advisor | null): boolean => {
  if (!user?.token) return false;
  if (__DEV__ && isDevModeAdvisor(user)) return false;
  if (isForbiddenDevPayload(user)) return false;
  if (user.canSendReports === false) return false;
  return isRedirectAllowedForAppReports(
    typeof user.redirect === "string" ? user.redirect.trim().toLowerCase() : "",
    user.training === true,
    user.isLider === true
  );
};

const syncTauriUpdaterForAdvisor = (user?: Advisor | null): void => {
  if (user && isAdvisorAllowedForUpdater(user)) {
    syncUpdaterSessionWithTauri({
      token: user.token,
      currentVersion: getAppVersion(),
    }).catch(() => {});
  } else {
    clearUpdaterSessionWithTauri().catch(() => {});
  }
};

export interface Dependiente {
  id: string;
  nombre: string;
  edad: string;
  parentesco: string;
  notas?: string;
}

export interface Hijo {
  id: string;
  nombre: string;
  edad: string;
  universidad: string;
  yearsFaltantes: number;
  costoProyectado: number;
  ahorroAnual: number;
  linked?: boolean;
  incluirAnalisis?: boolean;
}

export const isHijoAnalisisActivo = (h?: Pick<Hijo, "incluirAnalisis"> | null): boolean =>
  h?.incluirAnalisis !== false;

const isDependienteHijo = (parentesco?: string): boolean => {
  const norm = (parentesco || "").toLowerCase();
  return norm.includes("hijo") || norm.includes("hija");
};

export interface JubilacionData {
  esperanzaVida: string;
  edadRetiro: string;
  montoMensual: string;
  edadActual: string;
}

export interface ActivosData {
  ahorros: string;
  casa: string;
  otrosInmuebles: string;
  vehiculos: string;
  inversiones: string;
  otros: string;
}

export interface PasivosData {
  hipoteca: string;
  prestamos: string;
  tarjetas: string;
  limiteCredito: string;
  otros: string;
}

export interface SeguroItem {
  compania: string;
  plan: string;
  sumaAsegurada: string;
  prima: string;
}

export interface SegurosData {
  individual: SeguroItem;
  colectivo: SeguroItem;
  otros: SeguroItem;
}

export interface IngresosData {
  titular: string;
  conyuge: string;
  prestacionesTitular: string;
  prestacionesConyuge: string;
}

export interface GastosBasicosData {
  servicios: string;
  vivienda: string;
  alimentacion: string;
  colegios: string;
  transporte: string;
  seguros: string;
}

export interface GastosVariablesData {
  creditos: string;
  recreacion: string;
  entretenimiento: string;
  domestico: string;
  salud: string;
  otros: string;
}

export interface FallecimientoData {
  gastosSepelio: string;
  gastosIncapacidad: string;
}

export interface DetalleData {
  otrosIngresos: string;
  tasaInteres: string;
  planProteccion: string;
  planAhorro: string;
}

export interface CitaData {
  dia: string;
  mes: string;
  hora: string;
  lugar: string;
  necesitaDecisionMaker: boolean;
  nombreDecisionMaker: string;
}

export interface Referido {
  id: string;
  nombre: string;
  edad: string;
  estadoCivil?: string;
  ocupacion: string;
  telefono: string;
  entorno?: "Familiar" | "Social" | "Profesional" | "Personal";
  grupoFamiliar?: string;
  notas?: string;
}

export interface PerfilData {
  telefono: string;
  ocupacion: string;
  hobbies: string;
  deporte: string;
  fuma: boolean;
  fechaNacimiento: string;
  estadoCivil: string;
  conyugeNombre: string;
  conyugeTelefono: string;
  conyugeFechaNacimiento: string;
  conyugeOcupacion: string;
  conyugeFuma: boolean;
  conyugeHobbies: string;
  conyugeDeporte: string;
  dependientes: Dependiente[];
  notaProteccion: string;
  notaEducacion: string;
  notaAhorro: string;
  notaJubilacion: string;
  notaSalud: string;
  notaRiesgos: string;
}

// Estructura de la Base de Datos Local
export interface ClienteGuardado {
  id: string;
  serverId?: string; // UUID devuelto por el servidor para re-ediciones (API v3)
  nombre: string;
  fechaCreacion: string;
  // NUEVO CAMPO: Estatus de venta (retro-compatible con old estatusCierre)
  estatusCierre?: boolean; // Legacy
  estatusAdquisicion?: "en_espera" | "descartado" | "cierre";
  tipoCierre?: string; // Legacy
  tiposCierre?: string[]; // Array de pólizas seleccionadas
  accompanimentStatus?: "unaccompanied" | "observation" | "demonstration";
  asesorAsignado?: { id: string; nombre: string }; // Para funciones de líder ("hecho para")
  creadoPor?: string; // Nombre del líder que creó este ADN ("hecho por", viene de relationship.created_by)
  sincronizado: boolean;
  data: any;
}

export interface NuevoAnalisisOptions {
  /** Conserva el asesor seleccionado globalmente al limpiar el formulario. */
  preserveAsesor?: boolean;
  /** Asigna explícitamente el asesor destino de forma atómica tras limpiar el formulario. */
  asesorAsignado?: { id: string; nombre: string } | null;
}

// Interfaz del Contexto
interface FinancialData {
  // Auth
  isInitialized: boolean;
  advisor: Advisor | null;
  login: (
    email: string,
    pass: string,
  ) => Promise<{ success: boolean; error?: string }>;
  logout: (reason?: LogoutReason) => Promise<void>;
  validateSession: (options?: { forceNetwork?: boolean }) => Promise<boolean>;
  isAuthenticated: boolean;
  bypassLoginForDev: (role?: 'lider' | 'admin' | 'asesor' | 'training') => Promise<void>;
  accessExpiresAt: string | null;

  // Reportes diagnósticos al administrador (API Desktop v19: POST /api/app-reports)
  canSendReports: boolean;
  isSendingReport: boolean;
  sendAppReport: (comment?: string) => Promise<AppReportResult>;

  // NUEVO: Líder / SuperAdmin
  isLider: boolean;
  isAdmin: boolean;
  equipoLider: { id: string; nombre: string }[];
  verificarLider: () => Promise<void>;
  asesorSeleccionadoGlobal: { id: string, nombre: string } | null;
  setAsesorSeleccionadoGlobal: (asesor: { id: string, nombre: string } | null) => void;

  // NUEVO: Sync
  syncStatus: SyncStatus;
  lastSyncTime: string | null;
  isOnline: boolean; // Simulado
  toggleOnlineSimulation: () => void; // Para probar sin internet
  forceSync: (overrideList?: ClienteGuardado[], skipCloudRefresh?: boolean) => Promise<string>;

  // NUEVO: Cloud Fetch
  currentServerId: string | null;
  listaNube: ClienteGuardado[];
  isFetchingCloud: boolean;
  fetchSincronizadosNube: () => Promise<void>;

  // Datos App
  userName: string;
  setUserName: (name: string) => void;
  nombreCliente: string;
  setNombreCliente: (name: string) => void;

  perfil: PerfilData;
  updatePerfil: (field: keyof PerfilData, value: any) => void;

  addDependiente: () => void;
  updateDependiente: (
    id: string,
    field: keyof Dependiente,
    value: string,
  ) => void;
  removeDependiente: (id: string) => void;

  hijos: Hijo[];
  updateHijoCompleto: (i: number, val: Hijo) => void;
  addHijo: () => void;
  removeHijo: (id: string) => void;

  jubilacion: JubilacionData;
  updateJubilacion: (f: keyof JubilacionData, v: string) => void;

  activos: ActivosData;
  updateActivo: (f: keyof ActivosData, v: string) => void;

  pasivos: PasivosData;
  updatePasivo: (f: keyof PasivosData, v: string) => void;

  seguros: SegurosData;
  updateSeguro: (t: keyof SegurosData, f: keyof SeguroItem, v: string) => void;

  ingresos: IngresosData;
  updateIngreso: (f: keyof IngresosData, v: string) => void;

  gastosBasicos: GastosBasicosData;
  updateGastoBasico: (f: keyof GastosBasicosData, v: string) => void;

  gastosVariables: GastosVariablesData;
  updateGastoVariable: (f: keyof GastosVariablesData, v: string) => void;

  fallecimiento: FallecimientoData;
  updateFallecimiento: (f: keyof FallecimientoData, v: string) => void;

  detalle: DetalleData;
  updateDetalle: (f: keyof DetalleData, v: string) => void;

  cita: CitaData;
  updateCita: (f: keyof CitaData, v: string) => void;

  referidos: Referido[];
  addReferido: () => void;
  updateReferido: (id: string, f: keyof Referido, v: string) => void;
  removeReferido: (id: string) => void;
  upsertReferido: (referido: Referido) => void;

  notas: string;
  updateNotas: (t: string) => void;

  piramideLevels: any[];
  updatePiramideOrder: (newOrder: any[]) => void;

  // Funciones CRM
  guardarProspecto: (
    estadoOverride?: "en_espera" | "descartado" | "cierre",
    polizasOverride?: string[],
    acompOverride?: "unaccompanied" | "observation" | "demonstration"
  ) => Promise<void>;
  cargarProspecto: (cliente: ClienteGuardado) => void;
  listaClientes: ClienteGuardado[];
  currentClientId: string | null;
  borrarCliente: (id: string) => Promise<void>;
  nuevoAnalisis: (silencioso?: boolean, options?: NuevoAnalisisOptions) => void;

  // Función para cambiar estatus de la venta
  toggleCierreProspecto: (
    id: string,
    nuevoEstado: boolean,
    tipo?: string,
  ) => void; // Legacy
  actualizarEstadoProspecto: (
    id: string,
    estadoEnums: "en_espera" | "descartado" | "cierre",
    tiposPoliza?: string[],
  ) => void;
  actualizarAcompanamiento: (
    id: string,
    status: "unaccompanied" | "observation" | "demonstration"
  ) => Promise<void>;
  actualizarAsesorProspecto: (
    id: string,
    nuevoAsesor: { id: string; nombre: string } | null
  ) => Promise<void>;

  // Modal Global
  showAlert: (msg: string) => void;
}

const FinancialContext = createContext<FinancialData | undefined>(undefined);

// ==========================================
// 2. VALORES INICIALES
// ==========================================
const initialPerfil: PerfilData = {
  telefono: "",
  ocupacion: "",
  hobbies: "",
  deporte: "",
  fuma: false,
  fechaNacimiento: "",
  estadoCivil: "",
  conyugeNombre: "",
  conyugeTelefono: "",
  conyugeFechaNacimiento: "",
  conyugeOcupacion: "",
  conyugeFuma: false,
  conyugeHobbies: "",
  conyugeDeporte: "",
  dependientes: [],
  notaProteccion: "",
  notaEducacion: "",
  notaAhorro: "",
  notaJubilacion: "",
  notaSalud: "",
  notaRiesgos: "",
};
const initialHijos: Hijo[] = [];
const initialJubilacion: JubilacionData = {
  esperanzaVida: "",
  edadRetiro: "",
  montoMensual: "",
  edadActual: "",
};
const initialActivos: ActivosData = {
  ahorros: "",
  casa: "",
  otrosInmuebles: "",
  vehiculos: "",
  inversiones: "",
  otros: "",
};
const initialPasivos: PasivosData = {
  hipoteca: "",
  prestamos: "",
  tarjetas: "",
  limiteCredito: "",
  otros: "",
};
const initialSeguros: SegurosData = {
  individual: { compania: "", plan: "", sumaAsegurada: "", prima: "" },
  colectivo: { compania: "", plan: "", sumaAsegurada: "", prima: "" },
  otros: { compania: "", plan: "", sumaAsegurada: "", prima: "" },
};
const initialIngresos: IngresosData = {
  titular: "",
  conyuge: "",
  prestacionesTitular: "",
  prestacionesConyuge: "",
};
const initialGastosBasicos: GastosBasicosData = {
  servicios: "",
  vivienda: "",
  alimentacion: "",
  colegios: "",
  transporte: "",
  seguros: "",
};
const initialGastosVariables: GastosVariablesData = {
  creditos: "",
  recreacion: "",
  entretenimiento: "",
  domestico: "",
  salud: "",
  otros: "",
};
const initialFallecimiento: FallecimientoData = {
  gastosSepelio: "",
  gastosIncapacidad: "",
};
const initialDetalle: DetalleData = {
  otrosIngresos: "",
  tasaInteres: "8",
  planProteccion: "10",
  planAhorro: "7",
};
const initialCita: CitaData = {
  dia: "",
  mes: "",
  hora: "",
  lugar: "",
  necesitaDecisionMaker: false,
  nombreDecisionMaker: "",
};
const INITIAL_PIRAMIDE_LEVELS = [
  { id: "jub", label: "JUBILACIÓN", color: "#0e8ece", icon: "plane" },
  { id: "aho", label: "AHORRO", color: "#2665ad", icon: "bank" },
  { id: "edu", label: "EDUCACIÓN", color: "#8cbe27", icon: "graduation-cap" },
  { id: "pro", label: "ESTILO DE VIDA", sublabel: "(Protección Familiar)", color: "#161616", icon: "shield" },
];

// ==========================================
// 3. PROVIDER PRINCIPAL
// ==========================================
export const FinancialProvider = ({ children }: { children: ReactNode }) => {
  // GLOBAL STATES
  const [isInitialized, setIsInitialized] = useState(false);
  const [advisor, setAdvisor] = useState<Advisor | null>(null);
  const advisorRef = useRef<Advisor | null>(null);
  advisorRef.current = advisor;
  const [userName, setUserName] = useState(""); // Nombre visual (legacy)

  // LÍDER DE EQUIPO / SUPERADMIN (API v16: /api/profile-advisors)
  const [isLider, setIsLider] = useState(false);
  const [equipoLider, setEquipoLider] = useState<{ id: string; nombre: string }[]>([]);
  const [asesorSeleccionadoGlobal, setAsesorSeleccionadoGlobalState] = useState<{ id: string; nombre: string } | null>(null);
  const asesorSeleccionadoGlobalRef = useRef<{ id: string; nombre: string } | null>(null);
  asesorSeleccionadoGlobalRef.current = asesorSeleccionadoGlobal;
  const setAsesorSeleccionadoGlobal = (asesor: { id: string; nombre: string } | null) => {
    asesorSeleccionadoGlobalRef.current = asesor;
    setAsesorSeleccionadoGlobalState(asesor);
  };
  const equipoLiderRef = useRef<{ id: string; nombre: string }[]>([]);
  const advisorsDirectoryRef = useRef<Record<string, string>>({});
  const adnAdvisorMapRef = useRef<Record<string, { id: string; nombre: string }>>({});
  const accessExpiresAtRef = useRef<string | null>(null);
  const sessionLoginTimeRef = useRef<number | null>(null);
  const sessionLastSeenAtRef = useRef<number | null>(null);
  const serverClockOffsetMsRef = useRef<number>(0);
  const lastOnlineValidatedAtRef = useRef<number>(0);
  const validateInFlightRef = useRef<Promise<boolean> | null>(null);
  const [isSendingReport, setIsSendingReport] = useState(false);
  const isSendingReportRef = useRef(false);

  const normalizeAdvisorName = (s?: string): string =>
    (s || "").trim().toLowerCase().replace(/\s+/g, " ");

  const updateEquipoLider = (list: { id: string; nombre: string }[]) => {
    equipoLiderRef.current = list;
    setEquipoLider(list);

    if (list.length > 0) {
      let dirChanged = false;
      const nextDir = { ...advisorsDirectoryRef.current };
      for (const item of list) {
        if (item.id && item.nombre && nextDir[item.nombre] !== item.id) {
          nextDir[item.nombre] = item.id;
          dirChanged = true;
        }
      }
      if (dirChanged) {
        advisorsDirectoryRef.current = nextDir;
        storage.setItem("advisors_directory_cache", JSON.stringify(nextDir)).catch(console.error);
      }
    }
  };

  const rememberAdnAdvisor = (
    serverId: string | undefined,
    asesor?: { id: string; nombre: string }
  ) => {
    if (!serverId || !asesor?.id) return;
    const prev = adnAdvisorMapRef.current[serverId];
    if (prev && prev.id === asesor.id && prev.nombre === asesor.nombre) return;
    const nextMap = {
      ...adnAdvisorMapRef.current,
      [serverId]: { id: asesor.id, nombre: asesor.nombre },
    };
    adnAdvisorMapRef.current = nextMap;
    storage.setItem("adn_advisor_map", JSON.stringify(nextMap)).catch(console.error);
  };

  const resolveAdvisorId = (
    nombre?: string,
    serverId?: string,
    currentId?: string
  ): string => {
    if (isValidUuid(currentId)) {
      const trimmed = currentId.trim();
      // Auto-reparación: si el UUID guardado ya no aparece en /api/profile-advisors pero
      // el mismo nombre aparece de forma única en la lista activa, usar el UUID vigente.
      // Si el nombre NO está en la lista activa (ej. excepción SuperAdmin para asesor expirado),
      // se preserva el UUID original.
      if (
        equipoLiderRef.current.length > 0 &&
        !equipoLiderRef.current.some((a) => a.id === trimmed) &&
        nombre
      ) {
        const normTarget = normalizeAdvisorName(nombre);
        const matches = equipoLiderRef.current.filter(
          (a) => normalizeAdvisorName(a.nombre) === normTarget && isValidUuid(a.id)
        );
        if (matches.length === 1) {
          return matches[0].id.trim();
        }
      }
      return trimmed;
    }
    if (serverId) {
      const mapped = adnAdvisorMapRef.current[serverId];
      if (mapped?.id && isValidUuid(mapped.id)) return mapped.id.trim();
      if (mapped?.id && !currentId) return mapped.id;
    }
    if (nombre) {
      const normTarget = normalizeAdvisorName(nombre);
      const activeMatch = equipoLiderRef.current.find(
        (a) => normalizeAdvisorName(a.nombre) === normTarget
      );
      if (activeMatch?.id) return activeMatch.id;
      const cachedId = advisorsDirectoryRef.current[nombre];
      if (cachedId) return cachedId;
    }
    return currentId || "";
  };

  const hydrateAsesorAsignado = (
    asesor?: { id: string; nombre: string },
    serverId?: string
  ): { id: string; nombre: string } | undefined => {
    if (!asesor) return undefined;
    const resolvedId = resolveAdvisorId(asesor.nombre, serverId, asesor.id);
    if (resolvedId === asesor.id) return asesor;
    return { id: resolvedId, nombre: asesor.nombre };
  };

  // CRM
  const [nombreCliente, setNombreCliente] = useState("");
  const [listaClientes, setListaClientes] = useState<ClienteGuardado[]>([]);
  const listaClientesRef = useRef<ClienteGuardado[]>([]);
  listaClientesRef.current = listaClientes;
  const [currentClientId, setCurrentClientId] = useState<string | null>(null);
  const currentClientIdRef = useRef<string | null>(null);
  currentClientIdRef.current = currentClientId;
  const updateCurrentClientId = (id: string | null) => {
    currentClientIdRef.current = id;
    setCurrentClientId(id);
  };
  const [currentServerId, setCurrentServerId] = useState<string | null>(null);
  const currentServerIdRef = useRef<string | null>(null);
  currentServerIdRef.current = currentServerId;
  const updateCurrentServerId = (id: string | null) => {
    currentServerIdRef.current = id;
    setCurrentServerId(id);
  };
  const [listaNube, setListaNube] = useState<ClienteGuardado[]>([]);
  const listaNubeRef = useRef<ClienteGuardado[]>([]);
  listaNubeRef.current = listaNube;
  const [isFetchingCloud, setIsFetchingCloud] = useState(false);
  const isSyncingRef = useRef(false);

  // Respaldo redundante en archivo muerto local para cada ADN sincronizado (cero pérdida de datos)
  const archiveSyncedClients = async (syncedClients: ClienteGuardado[]) => {
    if (syncedClients.length === 0) return;
    try {
      const rawArchive = await storage.getItem<string>("clientes_archive_db");
      const archiveDB: ClienteGuardado[] = rawArchive ? JSON.parse(rawArchive) : [];
      let changed = false;

      for (const synced of syncedClients) {
        if (!synced.serverId) continue;
        const entryToSave: ClienteGuardado = {
          ...synced,
          sincronizado: true,
        };
        const existingIdx = archiveDB.findIndex((a) => a.serverId === synced.serverId);
        if (existingIdx >= 0) {
          archiveDB[existingIdx] = entryToSave;
        } else {
          archiveDB.push(entryToSave);
        }
        changed = true;
      }

      if (changed) {
        await storage.setItem("clientes_archive_db", JSON.stringify(archiveDB));
      }
    } catch (e) {
      console.warn("No se pudo respaldar prospectos sincronizados en clientes_archive_db:", e);
    }
  };

  // Estados Data
  const [perfil, setPerfil] = useState<PerfilData>(initialPerfil);
  const [hijos, setHijos] = useState<Hijo[]>(initialHijos);
  const [jubilacion, setJubilacion] =
    useState<JubilacionData>(initialJubilacion);
  const [activos, setActivos] = useState<ActivosData>(initialActivos);
  const [pasivos, setPasivos] = useState<PasivosData>(initialPasivos);
  const [seguros, setSeguros] = useState<SegurosData>(initialSeguros);
  const [ingresos, setIngresos] = useState<IngresosData>(initialIngresos);
  const [gastosBasicos, setGastosBasicos] =
    useState<GastosBasicosData>(initialGastosBasicos);
  const [gastosVariables, setGastosVariables] = useState<GastosVariablesData>(
    initialGastosVariables,
  );
  const [fallecimiento, setFallecimiento] =
    useState<FallecimientoData>(initialFallecimiento);
  const [detalle, setDetalle] = useState<DetalleData>(initialDetalle);
  const [cita, setCita] = useState<CitaData>(initialCita);
  const [referidos, setReferidos] = useState<Referido[]>([]);
  const [accessExpiresAt, setAccessExpiresAt] = useState<string | null>(null);
  const [notas, setNotas] = useState("");
  const [piramideLevels, setPiramideLevels] = useState(INITIAL_PIRAMIDE_LEVELS);

  // --- ESTADOS DE SYNC ---
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("synced");
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
      ? navigator.onLine
      : true // Fallback seguro si navigator no existe (SSR)
  );
  const [lastSyncTime, setLastSyncTime] = useState<string | null>(null);

  // --- ESTADOS DEL MODAL GLOBAL ---
  const [alertVisible, setAlertVisible] = useState(false);
  const [alertMessage, setAlertMessage] = useState("");
  const [pendingDraftAlert, setPendingDraftAlert] = useState(false);

  const showAlert = (msg: string) => {
    setAlertMessage(msg);
    setAlertVisible(true);
  };

  // ELIMINADO: useEffect inicial duplicado que causaba Race Condition

  // AUTO BACKUP DRAFT (Borrador Temporal — solo con sesión activa)
  useEffect(() => {
    if (!isInitialized || !advisor) return; // Nunca persistir borradores sin sesión autenticada

    // Ignorar guardado si el prospecto está completamente en blanco (ej. justo después de "Nuevo Análisis" o al arrancar por 1ra vez)
    if (!currentClientId && !nombreCliente.trim() && !perfil.telefono.trim() && !perfil.ocupacion.trim()) {
      return;
    }

    const snapshot = {
      currentClientId,
      currentServerId: currentClientId ? currentServerId : null,
      asesorSeleccionadoGlobal,
      nombreCliente,
      perfil,
      hijos,
      jubilacion,
      activos,
      pasivos,
      seguros,
      ingresos,
      gastosBasicos,
      gastosVariables,
      fallecimiento,
      detalle,
      cita,
      referidos,
      notas,
      piramideLevels,
    };

    // Lo guardamos de manera asíncrona silenciosa
    storage.setItem("draft_prospect_v1", JSON.stringify(snapshot)).catch(e => {
      console.error("Error auto-saving draft:", e);
    });

  }, [
    isInitialized,
    advisor,
    currentClientId,
    currentServerId,
    asesorSeleccionadoGlobal,
    nombreCliente,
    perfil,
    hijos,
    jubilacion,
    activos,
    pasivos,
    seguros,
    ingresos,
    gastosBasicos,
    gastosVariables,
    fallecimiento,
    detalle,
    cita,
    referidos,
    notas,
    piramideLevels,
  ]);

  // DETECCIÓN DE CONECTIVIDAD EN TIEMPO REAL
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return; // SSR & Native guard

    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // AUTO SYNC TRIGGER
  // ACTUALIZACIÓN DE ESTADO DE UI (Sin trigger de red para evitar loops)
  useEffect(() => {
    // En modo capacitación (Advisor_Trainee / Training) no existe sincronización a la nube
    if (advisor?.training) {
      setSyncStatus("synced");
      return;
    }
    // Buscamos si hay algo SIN sincronizar
    const hayPendientes = listaClientes.some((c) => !c.sincronizado);
    if (hayPendientes) {
      setSyncStatus("pending");
    } else {
      setSyncStatus("synced");
    }
  }, [listaClientes, isOnline, advisor?.training]);

  // AUTO SYNC SOLO AL RECUPERAR CONEXIÓN
  // (Previene loops infinitos si la red rechaza los prospectos repetidamente,
  //  y nunca dispara peticiones sin sesión autenticada)
  useEffect(() => {
    const curAdvisor = advisorRef.current;
    if (
      isOnline &&
      curAdvisor?.token &&
      !curAdvisor.training &&
      (!__DEV__ || !isDevModeAdvisor(curAdvisor))
    ) {
      setListaClientes((currentList) => {
        const hayPendientes = currentList.some((c) => !c.sincronizado);
        if (hayPendientes) {
          // Pequeño retraso para salir del ciclo de renderizado de React
          setTimeout(() => {
            forceSync(currentList).catch((err) => console.warn("Network auto-sync error:", err));
          }, 1500);
        }
        return currentList;
      });
    }
  }, [isOnline]);

  // AppState Listener para sincronizar al volver del background (solo con sesión activa)
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextAppState) => {
      if (
        nextAppState === "active" &&
        isOnline &&
        advisor?.token &&
        !advisor.training &&
        (!__DEV__ || !isDevModeAdvisor(advisor))
      ) {
        const hayPendientes = listaClientesRef.current.some((c) => !c.sincronizado);
        if (hayPendientes) {
          setSyncStatus("pending");
          forceSync().catch((err) => console.warn("Background auto-sync error:", err));
        }
      }
    });

    return () => {
      subscription.remove();
    };
  }, [listaClientes, isOnline, advisor]);

  // AUTO SYNC AL INICIAR LA APP (Cold Boot) Y TRAS INICIAR SESIÓN (Post-Login)
  useEffect(() => {
    if (
      isInitialized &&
      isOnline &&
      advisor?.token &&
      !advisor.training &&
      (!__DEV__ || !isDevModeAdvisor(advisor))
    ) {
      const hayPendientes = listaClientesRef.current.some((c) => !c.sincronizado);
      if (hayPendientes) {
        setSyncStatus("pending");
        // Pequeño retraso para evitar sobrecargar el arranque y permitir cargar /api/profile-advisors
        const timer = setTimeout(() => {
          forceSync().catch((err) => console.warn("Init/Login auto-sync error:", err));
        }, 3000);
        return () => clearTimeout(timer);
      }
    }
  }, [isInitialized, advisor?.token]);

  // --- HELPER: Convierte fecha DD/MM/AAAA a edad (Num) ---
  const calculateAgeNumber = (dateString: string): string => {
    if (!dateString || dateString.length < 10) return "";
    const parts = dateString.split("/");
    if (parts.length !== 3) return "";
    const day = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10);
    const year = parseInt(parts[2], 10);
    if (isNaN(day) || isNaN(month) || isNaN(year)) return "";

    const today = new Date();
    const todayMonth = today.getMonth() + 1;
    const todayDate = today.getDate();
    let age = today.getFullYear() - year;
    if (todayMonth < month || (todayMonth === month && todayDate < day)) {
      age--;
    }
    return age >= 0 ? age.toString() : "";
  };

  // AGE SYNC TRIGGER (0-entrevista -> 3-jubilacion)
  useEffect(() => {
    if (perfil.fechaNacimiento) {
      const computedAgeStr = calculateAgeNumber(perfil.fechaNacimiento);
      if (computedAgeStr && computedAgeStr !== jubilacion.edadActual) {
        setJubilacion((prev) => ({ ...prev, edadActual: computedAgeStr }));
      }
    }
  }, [perfil.fechaNacimiento]);

  // CHILDREN SYNC TRIGGER (0-entrevista -> 2-educacion)
  useEffect(() => {
    if (!isInitialized) return;

    const dependientesHijos = (perfil?.dependientes || []).filter(d =>
      isDependienteHijo(d?.parentesco)
    );

    setHijos(prevHijos => {
      let changed = false;
      let newHijos = [...prevHijos];
      const currentYear = new Date().getFullYear();
      const usedFallbackIndices = new Set<number>();

      const hijosMap = new Map();
      newHijos.forEach((h, idx) => hijosMap.set(h.id, { h, idx }));
      const depHijosIds = new Set(dependientesHijos.map(d => d.id));

      dependientesHijos.forEach(dep => {
        if (hijosMap.has(dep.id)) {
          const { h, idx } = hijosMap.get(dep.id);
          if (h.nombre !== dep.nombre || h.edad !== dep.edad) {
            const updatedHijo = { ...h, nombre: dep.nombre, edad: dep.edad };

            // Si cambió la edad, recalculamos costos
            if (h.edad !== dep.edad) {
              const edadNum = parseInt(dep.edad);
              if (!isNaN(edadNum) && updatedHijo.universidad) {
                const faltan = 18 - edadNum;
                const yearsFaltantes = faltan > 0 ? faltan : 0;
                const yearEntrada = currentYear + yearsFaltantes;
                const costo = getCostoUniversidad(updatedHijo.universidad, yearEntrada);
                let ahorro = 0;
                if (yearsFaltantes <= 0) {
                  ahorro = costo;
                } else {
                  ahorro = costo / yearsFaltantes;
                }
                updatedHijo.yearsFaltantes = yearsFaltantes;
                updatedHijo.costoProyectado = costo;
                updatedHijo.ahorroAnual = ahorro;
              } else {
                updatedHijo.yearsFaltantes = 0;
                updatedHijo.costoProyectado = 0;
                updatedHijo.ahorroAnual = 0;
              }
            }
            newHijos[idx] = updatedHijo;
            changed = true;
          }
        } else {
          // --- FALLBACK: Buscar hijo existente por nombre para evitar duplicados ---
          // Usa un Set de índices ya vinculados y evita re-vincular nombres vacíos o
          // hijos que ya pertenecen a otro dependiente activo.
          const depNombreNorm = dep.nombre.trim().toLowerCase();
          const fallbackIdx = depNombreNorm
            ? newHijos.findIndex((h, idx) =>
                h.nombre.trim().toLowerCase() === depNombreNorm &&
                !usedFallbackIndices.has(idx) &&
                !depHijosIds.has(h.id)
              )
            : -1;

          if (fallbackIdx >= 0) {
            // Re-vincular: actualizar ID y datos del dependiente sin crear duplicado
            usedFallbackIndices.add(fallbackIdx);
            const existingHijo = newHijos[fallbackIdx];
            newHijos[fallbackIdx] = { ...existingHijo, id: dep.id, nombre: dep.nombre, edad: dep.edad, linked: true };
            // Actualizar en el mapa para no usarlo dos veces
            hijosMap.set(dep.id, { h: newHijos[fallbackIdx], idx: fallbackIdx });
            changed = true;
          } else {
            // Genuinamente nuevo hijo detectado en dependientes
            const edadNum = parseInt(dep.edad);
            const defaultUni = LISTA_UNIVERSIDADES[0];
            let yearsFaltantes = 0;
            let costoProyectado = 0;
            let ahorroAnual = 0;

            if (!isNaN(edadNum)) {
              const faltan = 18 - edadNum;
              yearsFaltantes = faltan > 0 ? faltan : 0;
              const yearEntrada = currentYear + yearsFaltantes;
              costoProyectado = getCostoUniversidad(defaultUni, yearEntrada);
              if (yearsFaltantes <= 0) {
                ahorroAnual = costoProyectado;
              } else {
                ahorroAnual = costoProyectado / yearsFaltantes;
              }
            }

            newHijos.push({
              id: dep.id, // Usar el mismo ID para vincularlos
              nombre: dep.nombre,
              edad: dep.edad,
              universidad: defaultUni,
              yearsFaltantes,
              costoProyectado,
              ahorroAnual,
              linked: true,
              incluirAnalisis: true,
            });
            changed = true;
          }
        }
      });

      // Si a un dependiente se le cambió el parentesco (ya no es hijo) pero su ID sigue en perfil.dependientes
      const allDepIds = new Set(perfil.dependientes.map(d => d.id));
      const validHijosIds = new Set(dependientesHijos.map(d => d.id));

      const filteredHijos = newHijos.filter(h => {
        if (allDepIds.has(h.id) && !validHijosIds.has(h.id)) {
          changed = true;
          return false;
        }
        return true;
      });

      return changed ? filteredHijos : prevHijos;
    });
  }, [perfil.dependientes, isInitialized]);

  // --- HELPER: Mapeo de campos español → inglés para el payload (API Desktop v16) ---
  // Garantiza tipos JSON estrictos (integer vs number, boolean, string), allowlist exacto
  // sin campos desconocidos (evita 400) y límites UTF-8 en bytes (referrals[].notes <= 255B).
  const mapInsuranceItem = (item: any) => ({
    company: toSafeString(item?.compania),
    plan: toSafeString(item?.plan),
    coverage_amount: parseFloatSafe(item?.sumaAsegurada),
    premium: parseFloatSafe(item?.prima),
  });

  const mapClientData = (data: any) => ({
    profile: {
      phone: toSafeString(data.perfil?.telefono),
      occupation: toSafeString(data.perfil?.ocupacion),
      hobbies: toSafeString(data.perfil?.hobbies),
      sport: toSafeString(data.perfil?.deporte),
      smoker: Boolean(data.perfil?.fuma),
      birth_date: toSafeString(data.perfil?.fechaNacimiento),
      marital_status: toSafeString(data.perfil?.estadoCivil),
      spouse_name: toSafeString(data.perfil?.conyugeNombre),
      spouse_phone: toSafeString(data.perfil?.conyugeTelefono),
      spouse_birth_date: toSafeString(data.perfil?.conyugeFechaNacimiento),
      spouse_occupation: toSafeString(data.perfil?.conyugeOcupacion),
      spouse_smoker: Boolean(data.perfil?.conyugeFuma),
      spouse_hobbies: toSafeString(data.perfil?.conyugeHobbies),
      spouse_sport: toSafeString(data.perfil?.conyugeDeporte),
      dependents: (data.perfil?.dependientes || []).map((d: any) => ({
        name: toSafeString(d?.nombre),
        age: parseIntSafe(d?.edad),
        relationship: toSafeString(d?.parentesco),
        notes: toSafeString(d?.notas),
      })),
      note_protection: toSafeString(data.perfil?.notaProteccion),
      note_education: toSafeString(data.perfil?.notaEducacion),
      note_savings: toSafeString(data.perfil?.notaAhorro),
      note_retirement: toSafeString(data.perfil?.notaJubilacion),
      note_health: toSafeString(data.perfil?.notaSalud),
      note_risks: toSafeString(data.perfil?.notaRiesgos),
    },
    children: (data.hijos || [])
      .filter((h: any) => isHijoAnalisisActivo(h))
      .map((h: any) => ({
        name: toSafeString(h?.nombre),
        age: parseIntSafe(h?.edad),
        university: toSafeString(h?.universidad),
        years_remaining: parseIntSafe(h?.yearsFaltantes),
        projected_cost: parseFloatSafe(h?.costoProyectado),
        annual_savings: parseFloatSafe(h?.ahorroAnual),
      })),
    retirement: {
      life_expectancy: parseIntSafe(data.jubilacion?.esperanzaVida),
      retirement_age: parseIntSafe(data.jubilacion?.edadRetiro),
      monthly_amount: parseFloatSafe(data.jubilacion?.montoMensual),
      current_age: parseIntSafe(data.jubilacion?.edadActual),
    },
    assets: {
      savings: parseFloatSafe(data.activos?.ahorros),
      house: parseFloatSafe(data.activos?.casa),
      other_properties: parseFloatSafe(data.activos?.otrosInmuebles),
      vehicles: parseFloatSafe(data.activos?.vehiculos),
      investments: parseFloatSafe(data.activos?.inversiones),
      other: parseFloatSafe(data.activos?.otros),
    },
    liabilities: {
      mortgage: parseFloatSafe(data.pasivos?.hipoteca),
      loans: parseFloatSafe(data.pasivos?.prestamos),
      credit_cards: parseFloatSafe(data.pasivos?.tarjetas),
      credit_limit: parseFloatSafe(data.pasivos?.limiteCredito),
      other: parseFloatSafe(data.pasivos?.otros),
    },
    insurance: {
      individual: mapInsuranceItem(data.seguros?.individual),
      group: mapInsuranceItem(data.seguros?.colectivo),
      other: mapInsuranceItem(data.seguros?.otros),
    },
    income: {
      holder: parseFloatSafe(data.ingresos?.titular),
      spouse: parseFloatSafe(data.ingresos?.conyuge),
      holder_benefits: toSafeString(data.ingresos?.prestacionesTitular),
      spouse_benefits: toSafeString(data.ingresos?.prestacionesConyuge),
    },
    fixed_expenses: {
      utilities: parseFloatSafe(data.gastosBasicos?.servicios),
      housing: parseFloatSafe(data.gastosBasicos?.vivienda),
      food: parseFloatSafe(data.gastosBasicos?.alimentacion),
      schools: parseFloatSafe(data.gastosBasicos?.colegios),
      transportation: parseFloatSafe(data.gastosBasicos?.transporte),
      insurance: parseFloatSafe(data.gastosBasicos?.seguros),
    },
    variable_expenses: {
      credit_payments: parseFloatSafe(data.gastosVariables?.creditos),
      recreation: parseFloatSafe(data.gastosVariables?.recreacion),
      entertainment: parseFloatSafe(data.gastosVariables?.entretenimiento),
      household: parseFloatSafe(data.gastosVariables?.domestico),
      health: parseFloatSafe(data.gastosVariables?.salud),
      other: parseFloatSafe(data.gastosVariables?.otros),
    },
    death_expenses: {
      funeral_costs: parseFloatSafe(data.fallecimiento?.gastosSepelio),
      disability_costs: parseFloatSafe(data.fallecimiento?.gastosIncapacidad),
    },
    plan_details: {
      other_income: parseFloatSafe(data.detalle?.otrosIngresos),
      interest_rate: parseFloatSafe(data.detalle?.tasaInteres),
      protection_plan: parseFloatSafe(data.detalle?.planProteccion),
      savings_plan: parseFloatSafe(data.detalle?.planAhorro),
    },
    appointment: {
      day: toSafeString(data.cita?.dia),
      month: toSafeString(data.cita?.mes),
      time: toSafeString(data.cita?.hora),
      location: toSafeString(data.cita?.lugar),
      needs_decision_maker: Boolean(data.cita?.necesitaDecisionMaker),
      decision_maker_name: toSafeString(data.cita?.nombreDecisionMaker),
    },
    referrals: (data.referidos || []).map((r: any) => ({
      name: toSafeString(r?.nombre),
      age: parseIntSafe(r?.edad),
      marital_status: toSafeString(r?.estadoCivil),
      occupation: toSafeString(r?.ocupacion),
      phone: toSafeString(r?.telefono),
      circle: toSafeString(r?.entorno),
      family_group: toSafeString(r?.grupoFamiliar),
      // API v16: max 255 BYTES en UTF-8 (acentos cuentan doble)
      notes: truncateToUtf8Bytes(toSafeString(r?.notas), 255),
    })),
    notes: toSafeString(data.notas),
    priority_levels: (data.piramideLevels || []).map((l: any) => ({
      id: toSafeString(l?.id),
      label: toSafeString(l?.label),
      color: toSafeString(l?.color),
      icon: toSafeString(l?.icon),
    })),
  });

  // --- HELPER: Mapeo inverso inglés → español (para respuestas del servidor) ---
  // toStr: convierte cualquier valor a string para que la UI pueda llamar .replace()
  // en el formateo de números. El servidor devuelve numbers, la UI espera strings.
  const toStr = (val: any): string => {
    if (val === null || val === undefined) return "";
    return String(val);
  };

  const unmapInsuranceItem = (item: any) => ({
    compania: item?.company || "",
    plan: item?.plan || "",
    sumaAsegurada: toStr(item?.coverage_amount),
    prima: toStr(item?.premium),
  });

  const unmapReferralsList = (referralsData: any[]) => {
    // La pantalla 7-referidos.tsx busca referidos por ID con formato "${entorno}-${index}".
    // Ejemplo: "Familiar-0", "Personal-1", "Social-0", etc.
    const rawRefs = (referralsData || []).map((r: any) => ({
      nombre: r.name || r.nombre || "",
      edad: toStr(r.age ?? r.edad),
      estadoCivil: r.marital_status || r.estadoCivil || "",
      ocupacion: r.occupation || r.ocupacion || "",
      telefono: r.phone || r.telefono || "",
      entorno: r.circle || r.entorno || "Personal",
      grupoFamiliar: r.family_group || r.grupoFamiliar || "",
      notas: r.notes || r.notas || "",
    }));

    const entornoCounters: Record<string, number> = {};
    return rawRefs.map((ref: any) => {
      const env = ref.entorno;
      const idx = entornoCounters[env] || 0;
      entornoCounters[env] = idx + 1;
      return { ...ref, id: `${env}-${idx}` };
    });
  };

  const unmapClientData = (data: any) => {
    const ts = Date.now();

    // 1. Generar dependientes con IDs estables (timestamp compartido)
    const rawDependents = Array.isArray(data.profile?.dependents)
      ? data.profile.dependents.filter((d: any) => d && typeof d === "object")
      : [];
    const dependientes = rawDependents.map((d: any, i: number) => ({
      id: d.id || `dep-${ts}-${i}`,
      nombre: d.name || "",
      edad: toStr(d.age),
      parentesco: d.relationship || "",
      notas: d.notes || "",
    }));

    // 2. Identificar dependientes que son hijos para cross-reference con el arreglo de children
    const depHijos = dependientes.filter((d: any) =>
      isDependienteHijo(d.parentesco)
    );

    // 3. Generar hijos con IDs alineados a sus dependientes correspondientes.
    //    - Paso 1: Emparejar hijos del servidor (análisis activo) con dependientes "Hijo" por ID o nombre+edad.
    //    - Paso 2: Emparejar remanentes por nombre no vacío (por si la edad difiere).
    //    - Paso 3: Cualquier dependiente "Hijo" ausente en data.children se restaura con incluirAnalisis: false
    //      para preservar la exclusión del análisis educativo sin alterar el contrato del backend.
    const usedDepIds = new Set<string>();
    const matchedDepByChildIdx = new Map<number, any>();
    const rawChildren = Array.isArray(data.children)
      ? data.children.filter((h: any) => h && typeof h === "object")
      : [];

    rawChildren.forEach((h: any, i: number) => {
      const nombre = h.name || "";
      const edad = toStr(h.age);

      let matchingDep = h.id
        ? depHijos.find((d: any) => d.id === h.id && !usedDepIds.has(d.id))
        : undefined;

      if (!matchingDep) {
        matchingDep = depHijos.find((d: any) =>
          d.nombre.trim().toLowerCase() === nombre.trim().toLowerCase() &&
          d.edad === edad &&
          !usedDepIds.has(d.id)
        );
      }

      if (matchingDep) {
        usedDepIds.add(matchingDep.id);
        matchedDepByChildIdx.set(i, matchingDep);
      }
    });

    rawChildren.forEach((h: any, i: number) => {
      if (matchedDepByChildIdx.has(i)) return;
      const nombreNorm = (h.name || "").trim().toLowerCase();
      if (!nombreNorm) return;

      const matchingDep = depHijos.find((d: any) =>
        d.nombre.trim().toLowerCase() === nombreNorm &&
        !usedDepIds.has(d.id)
      );
      if (matchingDep) {
        usedDepIds.add(matchingDep.id);
        matchedDepByChildIdx.set(i, matchingDep);
      }
    });

    const enabledByDepId = new Map<string, Hijo>();
    const unlinkedChildren: Hijo[] = [];

    rawChildren.forEach((h: any, i: number) => {
      const nombre = h.name || "";
      const edad = toStr(h.age);
      const matchingDep = matchedDepByChildIdx.get(i);
      const id = matchingDep ? matchingDep.id : (h.id || `hijo-${ts}-${i}`);

      const mappedChild: Hijo = {
        id,
        nombre,
        edad,
        universidad: h.university || "",
        yearsFaltantes: h.years_remaining ?? 0,
        costoProyectado: h.projected_cost ?? 0,
        ahorroAnual: h.annual_savings ?? 0,
        ...(matchingDep ? { linked: true } : {}),
        incluirAnalisis: true,
      };

      if (matchingDep) {
        enabledByDepId.set(matchingDep.id, mappedChild);
      } else {
        unlinkedChildren.push(mappedChild);
      }
    });

    const hijos: Hijo[] = [
      ...depHijos.map((dep: any) => {
        const existing = enabledByDepId.get(dep.id);
        if (existing) return existing;
        return {
          id: dep.id,
          nombre: dep.nombre,
          edad: dep.edad,
          universidad: LISTA_UNIVERSIDADES[0],
          yearsFaltantes: 0,
          costoProyectado: 0,
          ahorroAnual: 0,
          linked: true,
          incluirAnalisis: false,
        };
      }),
      ...unlinkedChildren,
    ];

    return {
      perfil: {
        telefono: data.profile?.phone || "",
        ocupacion: data.profile?.occupation || "",
        hobbies: data.profile?.hobbies || "",
        deporte: data.profile?.sport || "",
        fuma: data.profile?.smoker || false,
        fechaNacimiento: data.profile?.birth_date || "",
        estadoCivil: data.profile?.marital_status || "",
        conyugeNombre: data.profile?.spouse_name || "",
        conyugeTelefono: data.profile?.spouse_phone || "",
        conyugeFechaNacimiento: data.profile?.spouse_birth_date || "",
        conyugeOcupacion: data.profile?.spouse_occupation || "",
        conyugeFuma: data.profile?.spouse_smoker || false,
        conyugeHobbies: data.profile?.spouse_hobbies || "",
        conyugeDeporte: data.profile?.spouse_sport || "",
        dependientes,
        notaProteccion: data.profile?.note_protection || "",
        notaEducacion: data.profile?.note_education || "",
        notaAhorro: data.profile?.note_savings || "",
        notaJubilacion: data.profile?.note_retirement || "",
        notaSalud: data.profile?.note_health || "",
        notaRiesgos: data.profile?.note_risks || "",
      },
      hijos,
      jubilacion: {
        esperanzaVida: toStr(data.retirement?.life_expectancy),
        edadRetiro: toStr(data.retirement?.retirement_age),
        montoMensual: toStr(data.retirement?.monthly_amount),
        edadActual: toStr(data.retirement?.current_age),
      },
      activos: {
        ahorros: toStr(data.assets?.savings),
        casa: toStr(data.assets?.house),
        otrosInmuebles: toStr(data.assets?.other_properties),
        vehiculos: toStr(data.assets?.vehicles),
        inversiones: toStr(data.assets?.investments),
        otros: toStr(data.assets?.other),
      },
      pasivos: {
        hipoteca: toStr(data.liabilities?.mortgage),
        prestamos: toStr(data.liabilities?.loans),
        tarjetas: toStr(data.liabilities?.credit_cards),
        limiteCredito: toStr(data.liabilities?.credit_limit),
        otros: toStr(data.liabilities?.other),
      },
      seguros: {
        individual: unmapInsuranceItem(data.insurance?.individual),
        colectivo: unmapInsuranceItem(data.insurance?.group),
        otros: unmapInsuranceItem(data.insurance?.other),
      },
      ingresos: {
        titular: toStr(data.income?.holder),
        conyuge: toStr(data.income?.spouse),
        prestacionesTitular: data.income?.holder_benefits || "",
        prestacionesConyuge: data.income?.spouse_benefits || "",
      },
      gastosBasicos: {
        servicios: toStr(data.fixed_expenses?.utilities),
        vivienda: toStr(data.fixed_expenses?.housing),
        alimentacion: toStr(data.fixed_expenses?.food),
        colegios: toStr(data.fixed_expenses?.schools),
        transporte: toStr(data.fixed_expenses?.transportation),
        seguros: toStr(data.fixed_expenses?.insurance),
      },
      gastosVariables: {
        creditos: toStr(data.variable_expenses?.credit_payments),
        recreacion: toStr(data.variable_expenses?.recreation),
        entretenimiento: toStr(data.variable_expenses?.entertainment),
        domestico: toStr(data.variable_expenses?.household),
        salud: toStr(data.variable_expenses?.health),
        otros: toStr(data.variable_expenses?.other),
      },
      fallecimiento: {
        gastosSepelio: toStr(data.death_expenses?.funeral_costs),
        gastosIncapacidad: toStr(data.death_expenses?.disability_costs),
      },
      detalle: {
        otrosIngresos: toStr(data.plan_details?.other_income),
        tasaInteres: toStr(data.plan_details?.interest_rate),
        planProteccion: toStr(data.plan_details?.protection_plan),
        planAhorro: toStr(data.plan_details?.savings_plan),
      },
      cita: {
        dia: data.appointment?.day || "",
        mes: data.appointment?.month || "",
        hora: data.appointment?.time || "",
        lugar: data.appointment?.location || "",
        necesitaDecisionMaker: data.appointment?.needs_decision_maker || false,
        nombreDecisionMaker: data.appointment?.decision_maker_name || "",
      },
      referidos: unmapReferralsList(data.referrals || []),
      notas: data.notes || "",
      piramideLevels: (() => {
        if (!Array.isArray(data.priority_levels) || data.priority_levels.length === 0) {
          return [...INITIAL_PIRAMIDE_LEVELS];
        }
        const validLevels = data.priority_levels
          .filter((l: any) => l && l.id && l.label && l.color && l.icon)
          .map((l: any) => ({
            id: l.id,
            label: l.label,
            color: l.color,
            icon: l.icon,
          }));
        // Si el filtro eliminó todos los items (datos corruptos), usar defaults
        return validLevels.length > 0 ? validLevels : [...INITIAL_PIRAMIDE_LEVELS];
      })(),
    };
  };

  // --- HELPER: Constructor único de payload para POST /api/profiles/new (API Desktop v16) ---
  const VALID_ACCOMPANIMENT = new Set(["unaccompanied", "demonstration", "observation"]);

  const buildClientPayloadEntry = (cliente: ClienteGuardado) => {
    const localStatus =
      cliente.estatusAdquisicion || (cliente.estatusCierre ? "cierre" : "en_espera");
    let acqStatus: "pending" | "cancelled" | "completed" = "pending";
    if (localStatus === "en_espera") acqStatus = "pending";
    if (localStatus === "descartado") acqStatus = "cancelled";
    if (localStatus === "cierre") acqStatus = "completed";

    const rawAcomp = cliente.accompanimentStatus || "unaccompanied";
    const accompanimentStatus = VALID_ACCOMPANIMENT.has(rawAcomp)
      ? rawAcomp
      : "unaccompanied";

    const rawName = toSafeString(cliente.nombre).trim();
    const safeName = truncateToUtf8Bytes(rawName, 100) || "Sin Nombre";

    // API v16: solo enviar campos documentados activos (se omite `is_closed` y `created_at`
    // porque el servidor confirma que no tienen efecto ni se almacenan).
    const payloadClient: Record<string, any> = {
      name: safeName,
      acquisition_status: acqStatus,
      accompaniment_status: accompanimentStatus,
      closing_types: (
        cliente.tiposCierre || (cliente.tipoCierre ? [cliente.tipoCierre] : [])
      )
        .map(toSafeString)
        .filter((t) => t.length > 0),
      data: mapClientData(cliente.data || {}),
    };

    // API v16: `id` debe ser un UUID bien formado; un string inválido causa 400 text/plain.
    let sentServerId: string | undefined;
    if (cliente.serverId) {
      if (isValidUuid(cliente.serverId)) {
        sentServerId = cliente.serverId.trim();
        payloadClient.id = sentServerId;
      } else {
        Logger.warn(`serverId inválido omitido para evitar 400`, {
          clienteId: cliente.id,
          serverId: cliente.serverId,
        });
      }
    }

    // API v16: preservar `advisor_id` (incluyendo excepción SuperAdmin) solo si es UUID válido.
    const resolvedAdvisorId = cliente.asesorAsignado
      ? resolveAdvisorId(
        cliente.asesorAsignado.nombre,
        sentServerId || cliente.serverId,
        cliente.asesorAsignado.id
      )
      : "";
    if (resolvedAdvisorId && isValidUuid(resolvedAdvisorId)) {
      payloadClient.advisor_id = resolvedAdvisorId;
    } else if (resolvedAdvisorId) {
      Logger.warn(`advisor_id inválido omitido para evitar 400`, {
        clienteId: cliente.id,
        advisorId: resolvedAdvisorId,
      });
    } else if (cliente.asesorAsignado) {
      Logger.warn(`asesorAsignado sin UUID resoluble omitido en payload`, {
        clienteId: cliente.id,
      });
    }

    return { cliente, payloadClient, sentServerId, resolvedAdvisorId };
  };

  const sanitizePayloadJson = (payloadObj: any): string =>
    JSON.stringify(payloadObj, (_key, value) =>
      typeof value === "string"
        ? value.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
        : value
    );

  // --- SYNC COMO JSON PURO (API Desktop v16) ---
  const forceSync = async (overrideList?: ClienteGuardado[], skipCloudRefresh?: boolean): Promise<string> => {
    const activeAdvisor = advisorRef.current || advisor;

    if (isSyncingRef.current) {
      console.warn("Sincronización ya en curso. Ignorando petición concurrente.");
      return "Sincronización ya en curso.";
    }

    // CAPACITACIÓN BYPASS: Restricción absoluta para evitar enviar ADNs de prueba a la base de datos
    if (activeAdvisor?.training) {
      setSyncStatus("synced");
      return "ℹ️ Modo Capacitación: El ADN se ha guardado en tu memoria local exitosamente. No se sincronizará a la nube para no alterar las métricas reales.";
    }

    // DEV MODE BYPASS (eliminado por completo en compilaciones de producción)
    if (__DEV__ && isDevModeAdvisor(activeAdvisor)) {
      setSyncStatus("synced");
      return "✅ DEV-MODE: Guardado sólo local. Sincronización saltada.";
    }

    // GUARDIA DE SESIÓN: Nunca enviar POST /api/profiles/new sin token (evita 404 y logouts en pantalla de login)
    if (!activeAdvisor?.token) {
      return "ERROR: No hay sesión activa para sincronizar.";
    }

    if (!isOnline) {
      showAlert("Sin conexión. Los datos se guardarán localmente.");
      return "ERROR: No hay internet. Los datos siguen locales.";
    }

    isSyncingRef.current = true;
    setSyncStatus("syncing");

    try {
      // Usa la lista forzada (si se acaba de guardar algo) o el state más reciente
      const baseList = overrideList || listaClientesRef.current;

      // 1. Filtrar solo los pendientes (DELTAS)
      const clientesPendientes = baseList.filter((c) => !c.sincronizado);

      // Si no hay nada que subir, terminamos
      if (clientesPendientes.length === 0) {
        setSyncStatus("synced");
        return "✅ Todo está al día. No hay datos pendientes de envío.";
      }

      const isTest = typeof process !== "undefined" && Boolean(process.env?.JEST_WORKER_ID);
      const rawFirstDelayMs = isTest ? 10 : 400;
      const rawNextDelayMs = isTest ? 10 : 550; // <= 1.8 req/s (debajo del límite 2 req/s de v16)
      const rescueDelayMs = isTest ? 10 : 650; // <= 1.5 req/s

      // 2. Construir entradas estrictas según api-desktop-v16.yaml y particionar si superan 4MB (límite servidor 5MB)
      const allEntries = clientesPendientes.map(buildClientPayloadEntry);
      const oversizedNames: string[] = [];
      const chunks: (typeof allEntries)[] = [];
      let currentChunk: typeof allEntries = [];
      let currentChunkBytes = 20; // overhead aproximado de {"clients":[]}

      for (const entry of allEntries) {
        const singleSerialized = sanitizePayloadJson({ clients: [entry.payloadClient] });
        const singleBytes = getUtf8ByteLength(singleSerialized);
        if (singleBytes > MAX_REQUEST_BODY_BYTES) {
          oversizedNames.push(entry.cliente.nombre);
          Logger.error(`Prospecto excede el límite de 5MB de la API`, {
            nombre: entry.cliente.nombre,
            bytes: singleBytes,
          });
          continue;
        }

        if (currentChunk.length > 0 && currentChunkBytes + singleBytes > SAFE_BATCH_BODY_BYTES) {
          chunks.push(currentChunk);
          currentChunk = [];
          currentChunkBytes = 20;
        }
        currentChunk.push(entry);
        currentChunkBytes += singleBytes;
      }
      if (currentChunk.length > 0) {
        chunks.push(currentChunk);
      }

      if (chunks.length === 0) {
        setSyncStatus("pending");
        showAlert(`No se pudo sincronizar (${oversizedNames.join(", ")}): el tamaño excede el límite máximo permitido de 5MB.`);
        return "ERROR: Payload excede el límite de 5MB.";
      }

      // 3. Envío al Servidor (API Desktop v16)
      const authHeaders = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${activeAdvisor.token}`,
      };

      const syncedSuccessIds = new Set<string>();
      const syncedCloudUpserts = new Map<string, ClienteGuardado>();
      const retainedAssignedIds = new Map<string, string>();
      const updatedAdvisorsMap = new Map<string, { id: string; nombre: string }>();
      let totalRawFailed = 0;
      let totalRescueSynced = 0;
      let totalRescueFailed = 0;
      const rescueFailedReasons: string[] = [];

      const recordSyncedClient = (
        cliente: ClienteGuardado,
        serverId: string,
        resolvedAdvisorId?: string
      ) => {
        syncedSuccessIds.add(cliente.id);
        const asesorFinal = cliente.asesorAsignado
          ? {
            id: resolvedAdvisorId || cliente.asesorAsignado.id,
            nombre: cliente.asesorAsignado.nombre,
          }
          : undefined;
        syncedCloudUpserts.set(serverId, {
          ...cliente,
          id: serverId,
          serverId,
          asesorAsignado: asesorFinal,
          sincronizado: true,
        });
      };

      for (const chunkEntries of chunks) {
        const payload = { clients: chunkEntries.map((e) => e.payloadClient) };
        const sanitizedBody = sanitizePayloadJson(payload);

        Logger.info(`Sincronización iniciada`, {
          clientes: chunkEntries.length,
          conAdvisorId: chunkEntries.filter((e) => Boolean(e.payloadClient.advisor_id)).length,
          url: "/api/profiles/new",
        });

        const response = await apiFetch("/api/profiles/new", {
          method: "POST",
          headers: authHeaders,
          body: sanitizedBody,
        });

        if (response.status === 201) {
          // ÉXITO: Parsear respuesta para obtener UUIDs generados por el servidor
          let returnedUuids: string[] = [];
          let respuestaCrudaServidor: any = null;
          try {
            const resJson = await response.json();
            respuestaCrudaServidor = resJson;
            returnedUuids = Array.isArray(resJson?.data) ? resJson.data : [];
          } catch {
            returnedUuids = [];
          }

          Logger.info(`Respuesta del servidor 201`, {
            status: response.status,
            clientesEnviados: chunkEntries.length,
            uuidsRecibidos: returnedUuids.length,
          });

          // --- Mapeo de UUIDs alineado a v16 ---
          // v16: `data` contiene 1 UUID por cada cliente enviado SIN `id`, más cualquier
          // UUID de reemplazo si un `id` enviado colisionó con el perfil de otro asesor.
          // Clientes enviados con `id` propio o sin usar NO aparecen en `data` (puede venir vacío `[]`).
          const assignedIdsMap = new Map<string, string>();
          let uuidCursor = 0;

          if (chunkEntries.length === 1 && chunkEntries[0].sentServerId && returnedUuids.length === 1) {
            // Caso explícito de colisión en envío unitario: el servidor reemplazó el UUID
            assignedIdsMap.set(chunkEntries[0].cliente.id, returnedUuids[0]);
            uuidCursor = 1;
          } else {
            for (const entry of chunkEntries) {
              if (entry.sentServerId) {
                assignedIdsMap.set(entry.cliente.id, entry.sentServerId);
              } else if (returnedUuids[uuidCursor]) {
                assignedIdsMap.set(entry.cliente.id, returnedUuids[uuidCursor]);
                uuidCursor++;
              }
            }
          }

          const extraReplacementUuids = returnedUuids.slice(uuidCursor);

          // --- READ-AFTER-WRITE VALIDATION ---
          const failedSyncIds = new Set<string>();

          for (let i = 0; i < chunkEntries.length; i++) {
            const entry = chunkEntries[i];
            const pend = entry.cliente;
            let serverIdAsignado = assignedIdsMap.get(pend.id);

            if (!serverIdAsignado) {
              Logger.warn(`[Read-After-Write] Prospecto ${pend.nombre} no obtuvo un UUID. Considerado fallido.`);
              failedSyncIds.add(pend.id);
              continue;
            }

            try {
              await new Promise((resolve) =>
                setTimeout(resolve, i === 0 ? rawFirstDelayMs : rawNextDelayMs)
              );

              let checkRes = await apiFetch(`/api/profiles/${serverIdAsignado}`, {
                method: "GET",
                headers: { Authorization: `Bearer ${activeAdvisor.token}` },
              });

              // Si enviamos un `id` que colisionó con otro asesor en un batch mixto,
              // nuestro GET al ID viejo dará 404 y el UUID de reemplazo estará en `extraReplacementUuids`.
              if (
                checkRes.status === 404 &&
                entry.sentServerId &&
                extraReplacementUuids.length > 0
              ) {
                for (let k = 0; k < extraReplacementUuids.length; k++) {
                  const candidateUuid = extraReplacementUuids[k];
                  const retryCheck = await apiFetch(`/api/profiles/${candidateUuid}`, {
                    method: "GET",
                    headers: { Authorization: `Bearer ${activeAdvisor.token}` },
                  });
                  if (retryCheck.ok) {
                    serverIdAsignado = candidateUuid;
                    assignedIdsMap.set(pend.id, candidateUuid);
                    extraReplacementUuids.splice(k, 1);
                    checkRes = retryCheck;
                    Logger.info(`[Read-After-Write] Colisión UUID resuelta para ${pend.nombre}`, {
                      nuevoUuid: candidateUuid,
                    });
                    break;
                  }
                }
              }

              if (checkRes.ok) {
                const fullProfile = await checkRes.json();
                let parsedData: any = {};
                try {
                  if (typeof fullProfile.data === "string" && fullProfile.data.trim().length > 0) {
                    parsedData = JSON.parse(fullProfile.data);
                  } else if (typeof fullProfile.data === "object" && fullProfile.data !== null) {
                    parsedData = fullProfile.data;
                  }
                } catch {
                  parsedData = {};
                }

                const localPiramide = pend.data?.piramideLevels?.length || 0;
                const serverPiramide = Array.isArray(parsedData.priority_levels)
                  ? parsedData.priority_levels.length
                  : 0;

                const localReferidos = (pend.data?.referidos || []).filter(
                  (r: any) => r.nombre || r.telefono || r.notas
                ).length;
                const serverReferidos = (
                  fullProfile.referrals ||
                  fullProfile.referidos ||
                  parsedData.referrals ||
                  []
                ).length;

                const localHijos = (pend.data?.hijos || []).filter(
                  (h: any) => isHijoAnalisisActivo(h) && (h.nombre || h.universidad)
                ).length;
                const serverHijos = Array.isArray(parsedData.children)
                  ? parsedData.children.length
                  : 0;

                if (
                  localPiramide !== serverPiramide ||
                  localReferidos !== serverReferidos ||
                  localHijos !== serverHijos
                ) {
                  Logger.warn(
                    `[Read-After-Write] DISCREPANCIA DE DATOS PARA ${pend.nombre}. Piramide: ${localPiramide}vs${serverPiramide}, Referidos: ${localReferidos}vs${serverReferidos}, Hijos: ${localHijos}vs${serverHijos}. Se aceptará la versión del servidor.`
                  );
                }

                recordSyncedClient(pend, serverIdAsignado, entry.resolvedAdvisorId);
                if (pend.id === currentClientIdRef.current) {
                  updateCurrentServerId(serverIdAsignado);
                }
                if (pend.asesorAsignado && entry.resolvedAdvisorId) {
                  rememberAdnAdvisor(serverIdAsignado, {
                    id: entry.resolvedAdvisorId,
                    nombre: pend.asesorAsignado.nombre,
                  });
                }
              } else {
                Logger.warn(
                  `[Read-After-Write] No se pudo descargar a ${pend.nombre} para validar. Reteniendo copia local. Status: ${checkRes.status}`
                );
                failedSyncIds.add(pend.id);
                retainedAssignedIds.set(pend.id, serverIdAsignado);
              }
            } catch (e) {
              Logger.error(`[Read-After-Write] Error de red validando a ${pend.nombre}:`, e);
              failedSyncIds.add(pend.id);
              retainedAssignedIds.set(pend.id, serverIdAsignado);
            }
          }

          totalRawFailed += failedSyncIds.size;
          continue;
        }

        // --- Respuesta NO 201: leer cuerpo y clasificar según API v16 ---
        const bodyInfo = await safeReadResponseBody(response);

        // 1. Fallo real de autenticación/permiso (401 o 404 text/plain) → logout por revocación
        if (isProfilesNewAuthFailure(response.status, bodyInfo.contentType, bodyInfo.json)) {
          console.warn("🔒 SESIÓN DECLINADA DURANTE SINCRONIZACIÓN: Usuario eliminado o token inválido.");
          Logger.warn(`Sincronización rechazada (Sesión inválida)`, {
            status: response.status,
            contentType: bodyInfo.contentType,
          });
          await logout("revoked");
          return "ERROR: Sesión Inválida. Su acceso ha sido revocado y la sesión cerrada.";
        }

        // 2. Rate Limit persistente tras reintentos (429 text/plain) → NO es fallo fatal
        if (response.status === 429) {
          Logger.warn(`Rate limit 429 persistente al sincronizar`);
          setSyncStatus("pending");
          showAlert("El servidor está procesando muchas solicitudes (429). Tus datos están seguros y se reintentará automáticamente.");
          return "ERROR: Límite de peticiones (429). Reintenta en unos segundos.";
        }

        // 3. Si es 403 (not_authorized_for_advisor) o 404 JSON (some_advisors_not_found),
        //    refrescar /api/profile-advisors ANTES de reintentar para auto-reparar UUIDs obsoletos
        const isAdvisorAuthError =
          response.status === 403 ||
          (response.status === 404 && bodyInfo.json?.error === "some_advisors_not_found");
        if (isAdvisorAuthError && (activeAdvisor.isLider || isLider)) {
          await verificarLider().catch(() => { });
        }

        // 4. RESCUE MODE: en v16 un batch > 1 puede fallar completo por 1 solo prospecto
        //    con 400 (UUID/campo desconocido/body), 422 (validación/tipo), 403 o 404 JSON.
        const isRescuableBatch =
          chunkEntries.length > 1 &&
          (response.status === 400 ||
            response.status === 422 ||
            response.status === 403 ||
            isAdvisorAuthError);

        if (isRescuableBatch) {
          console.warn(
            `[SYNC-RESCUE] Batch falló con ${response.status}. Reintentando ${chunkEntries.length} prospectos individualmente...`
          );
          Logger.warn(
            `Batch falló con ${response.status}. Iniciando Rescue Mode para ${chunkEntries.length} prospectos`,
            { status: response.status, contentType: bodyInfo.contentType, body: bodyInfo.text }
          );

          for (let idx = 0; idx < chunkEntries.length; idx++) {
            // Reconstruir entrada con /api/profile-advisors recién refrescado (por si cambió el UUID de un asesor)
            const origEntry = chunkEntries[idx];
            const entry = isAdvisorAuthError
              ? buildClientPayloadEntry(origEntry.cliente)
              : origEntry;
            const cliente = entry.cliente;
            if (
              entry.resolvedAdvisorId &&
              cliente.asesorAsignado &&
              entry.resolvedAdvisorId !== cliente.asesorAsignado.id
            ) {
              updatedAdvisorsMap.set(cliente.id, {
                id: entry.resolvedAdvisorId,
                nombre: cliente.asesorAsignado.nombre,
              });
              Logger.info(`[SYNC-RESCUE] UUID de asesor actualizado automáticamente`, {
                cliente: cliente.nombre,
                asesor: cliente.asesorAsignado.nombre,
                anterior: cliente.asesorAsignado.id,
                nuevo: entry.resolvedAdvisorId,
              });
            }

            try {
              const singlePayload = { clients: [entry.payloadClient] };
              const sBody = sanitizePayloadJson(singlePayload);

              if (idx > 0) {
                await new Promise((resolve) => setTimeout(resolve, rescueDelayMs));
              }

              const sRes = await apiFetch("/api/profiles/new", {
                method: "POST",
                headers: authHeaders,
                body: sBody,
              });

              if (sRes.status === 201) {
                let returnedUuid: string | undefined;
                let respuestaCrudaRescate: any = null;
                try {
                  const j = await sRes.json();
                  respuestaCrudaRescate = j;
                  returnedUuid = Array.isArray(j?.data) ? j.data[0] : undefined;
                } catch { }

                // v16: si se envió `id` propio/sin colisión, `data` viene vacío `[]` y es éxito;
                // si era nuevo (sin sentServerId) y no volvió UUID, conservar copia local por seguridad.
                const effectiveUuid = returnedUuid || entry.sentServerId;
                if (!effectiveUuid) {
                  totalRescueFailed++;
                  rescueFailedReasons.push(`${cliente.nombre} (el servidor no devolvió UUID)`);
                  Logger.warn(`[SYNC-RESCUE] 201 sin UUID para prospecto nuevo "${cliente.nombre}". Conservando copia local por seguridad.`, {
                    bodyRespuesta: respuestaCrudaRescate,
                  });
                  continue;
                }

                recordSyncedClient(cliente, effectiveUuid, entry.resolvedAdvisorId);
                totalRescueSynced++;

                if (cliente.id === currentClientIdRef.current) {
                  updateCurrentServerId(effectiveUuid);
                }
                if (cliente.asesorAsignado && entry.resolvedAdvisorId) {
                  rememberAdnAdvisor(effectiveUuid, {
                    id: entry.resolvedAdvisorId,
                    nombre: cliente.asesorAsignado.nombre,
                  });
                }

                Logger.info(`Rescue Mode: Prospecto sincronizado`, {
                  clienteId: cliente.id,
                  uuid: effectiveUuid,
                  status: 201,
                });
              } else {
                const sBodyInfo = await safeReadResponseBody(sRes);
                if (isProfilesNewAuthFailure(sRes.status, sBodyInfo.contentType, sBodyInfo.json)) {
                  Logger.warn(`Sincronización rechazada en Rescue Mode (Sesión inválida)`, {
                    clienteId: cliente.id,
                    status: sRes.status,
                    contentType: sBodyInfo.contentType,
                  });
                  await logout("revoked");
                  return "ERROR: Sesión Inválida. Su acceso ha sido revocado y la sesión cerrada.";
                }

                let reason = `${cliente.nombre}`;
                if (sRes.status === 403) {
                  const asesorLabel = cliente.asesorAsignado?.nombre
                    ? `para ${cliente.asesorAsignado.nombre}`
                    : "para el asesor asignado";
                  reason = `${cliente.nombre} (sin autorización ${asesorLabel} — puedes cambiarlo en 'hecho para')`;
                } else if (sRes.status === 404 && sBodyInfo.json?.error === "some_advisors_not_found") {
                  reason = `${cliente.nombre} (asesor asignado no encontrado — puedes cambiarlo en 'hecho para')`;
                } else if (sRes.status === 422) {
                  const parsed422 = parse422Error(sBodyInfo.text, sBodyInfo.json);
                  reason = `${cliente.nombre} (${parsed422.userMessage})`;
                }

                totalRescueFailed++;
                rescueFailedReasons.push(reason);
                console.error(
                  `[SYNC-RESCUE] ❌ "${cliente.nombre}" falló individualmente: ${sRes.status} — ${sBodyInfo.text}`
                );
                Logger.error(`Rescue Mode: Prospecto falló`, {
                  clienteId: cliente.id,
                  status: sRes.status,
                  contentType: sBodyInfo.contentType,
                  errorCode: sBodyInfo.json?.error || null,
                  advisorIdEnviado: entry.resolvedAdvisorId || null,
                });
              }
            } catch (e) {
              totalRescueFailed++;
              rescueFailedReasons.push(cliente.nombre);
              console.error(`[SYNC-RESCUE] ❌ Excepción para "${cliente.nombre}":`, e);
              Logger.error(`Rescue Mode: Excepción en prospecto`, { nombre: cliente.nombre, error: e });
            }
          }
          continue;
        }

        // 4b. Auto-reintento unitario si tras refrescar /api/profile-advisors se encontró un UUID vigente distinto
        if (chunkEntries.length === 1 && isAdvisorAuthError) {
          const origEntry = chunkEntries[0];
          const refreshedEntry = buildClientPayloadEntry(origEntry.cliente);
          if (
            refreshedEntry.resolvedAdvisorId &&
            refreshedEntry.resolvedAdvisorId !== origEntry.resolvedAdvisorId
          ) {
            Logger.info(`Reintentando prospecto con UUID de asesor actualizado desde /api/profile-advisors`, {
              nombre: refreshedEntry.cliente.nombre,
              anterior: origEntry.resolvedAdvisorId,
              nuevo: refreshedEntry.resolvedAdvisorId,
            });
            const retryPayload = { clients: [refreshedEntry.payloadClient] };
            const retryRes = await apiFetch("/api/profiles/new", {
              method: "POST",
              headers: authHeaders,
              body: sanitizePayloadJson(retryPayload),
            });
            if (retryRes.status === 201) {
              let returnedUuid: string | undefined;
              try {
                const j = await retryRes.json();
                returnedUuid = Array.isArray(j?.data) ? j.data[0] : undefined;
              } catch { }
              const effectiveUuid = returnedUuid || refreshedEntry.sentServerId;
              if (effectiveUuid) {
                recordSyncedClient(
                  refreshedEntry.cliente,
                  effectiveUuid,
                  refreshedEntry.resolvedAdvisorId
                );
                if (refreshedEntry.cliente.id === currentClientIdRef.current) {
                  updateCurrentServerId(effectiveUuid);
                }
                if (refreshedEntry.cliente.asesorAsignado) {
                  rememberAdnAdvisor(effectiveUuid, {
                    id: refreshedEntry.resolvedAdvisorId,
                    nombre: refreshedEntry.cliente.asesorAsignado.nombre,
                  });
                }
                continue;
              } else {
                totalRescueFailed++;
                rescueFailedReasons.push(`${refreshedEntry.cliente.nombre} (el servidor no devolvió UUID)`);
                Logger.warn(`[SYNC-RETRY] 201 sin UUID para prospecto nuevo "${refreshedEntry.cliente.nombre}". Conservando copia local por seguridad.`);
                continue;
              }
            }
          }
        }

        // 5. Fallo individual (1 prospecto o error 5xx)
        console.error("Error from API:", response.status, bodyInfo.text);
        setSyncStatus("pending");

        if (response.status === 403) {
          const singleClient = chunkEntries[0]?.cliente;
          const asesorMsg = singleClient?.asesorAsignado?.nombre
            ? ` a ${singleClient.asesorAsignado.nombre}`
            : " al asesor seleccionado";
          showAlert(
            `El servidor no autoriza atribuir este ADN${asesorMsg} (403).\n\nTus datos están seguros en el dispositivo. Toca la etiqueta "hecho para" en su tarjeta del tablero para cambiar o quitar el asesor e intenta de nuevo.`
          );
        } else if (response.status === 404 && bodyInfo.json?.error === "some_advisors_not_found") {
          showAlert(
            "El asesor asignado a este ADN ya no fue encontrado en el sistema. Tus datos están seguros; toca la etiqueta \"hecho para\" en el tablero para cambiar o quitar el asesor."
          );
        } else if (response.status === 422) {
          const parsed422 = parse422Error(bodyInfo.text, bodyInfo.json);
          showAlert(`No se pudo sincronizar:\n${parsed422.userMessage}`);
        } else {
          showAlert(`Error ${response.status}: ${(bodyInfo.text || "Error del servidor").substring(0, 100)}`);
        }

        Logger.error(`Fallo de sincronización general`, {
          status: response.status,
          contentType: bodyInfo.contentType,
          errorCode: bodyInfo.json?.error || null,
          clientesEnLote: chunkEntries.length,
        });
        return "ERROR: Fallo al crear perfiles en el servidor.";
      }

      // 4. Consolidar actualizaciones de estado local, archivo redundante y vista de nube (cero desaparición de ADNs)
      const upsertedCloudList = Array.from(syncedCloudUpserts.values());
      if (upsertedCloudList.length > 0) {
        // 4a. Respaldo redundante en clientes_archive_db ANTES de retirar de clientes_db
        await archiveSyncedClients(upsertedCloudList);

        // 4b. Inserción optimista inmediata en listaNube para que ningún ADN sincronizado
        //     desaparezca del Tablero (incluso en sincronizaciones parciales o si falla GET /api/profiles)
        setListaNube((prev) => {
          const merged = [...prev];
          for (const item of upsertedCloudList) {
            const idx = merged.findIndex(
              (c) => c.serverId === item.serverId || c.id === item.serverId
            );
            if (idx >= 0) {
              merged[idx] = { ...merged[idx], ...item };
            } else {
              merged.unshift(item);
            }
          }
          listaNubeRef.current = merged;
          return merged;
        });
      }

      if (syncedSuccessIds.size > 0 || retainedAssignedIds.size > 0 || updatedAdvisorsMap.size > 0) {
        const applySyncUpdate = (prev: ClienteGuardado[]) =>
          prev
            .filter((c) => !syncedSuccessIds.has(c.id))
            .map((c) => {
              const assignedUuid = retainedAssignedIds.get(c.id);
              const updatedAdvisor = updatedAdvisorsMap.get(c.id);
              if (assignedUuid || updatedAdvisor) {
                return {
                  ...c,
                  ...(assignedUuid ? { serverId: assignedUuid } : {}),
                  ...(updatedAdvisor ? { asesorAsignado: updatedAdvisor } : {}),
                };
              }
              return c;
            });

        const nextLocalList = applySyncUpdate(listaClientesRef.current);
        listaClientesRef.current = nextLocalList;
        await storage.setItem("clientes_db", JSON.stringify(nextLocalList)).catch(console.error);
        setListaClientes((prev) => {
          const updated = applySyncUpdate(prev);
          listaClientesRef.current = updated;
          return updated;
        });
      }

      if (oversizedNames.length > 0) {
        rescueFailedReasons.push(...oversizedNames.map((n) => `${n} (excede 5MB)`));
        totalRescueFailed += oversizedNames.length;
      }

      if (totalRawFailed > 0) {
        showAlert(
          `⚠️ ATENCIÓN: ${totalRawFailed} prospecto(s) se enviaron pero el servidor no guardó sus datos completos. Se conservará la copia local y se reintentará en la próxima sincronización para evitar pérdida de datos.`
        );
      }

      if (totalRescueFailed > 0 && syncedSuccessIds.size > 0) {
        setSyncStatus("pending");
        setLastSyncTime(new Date().toLocaleTimeString());
        // CRÍTICO: Refrescar listaNube TAMBIÉN tras sincronización parcial para mantener el Tablero al día
        if (!skipCloudRefresh) {
          setTimeout(() => {
            fetchSincronizadosNube();
          }, 500);
        }
        showAlert(
          `✅ ${syncedSuccessIds.size} prospecto(s) sincronizado(s) con éxito.\n\n⚠️ No se pudo sincronizar: ${rescueFailedReasons.join(", ")}.\nSus datos están seguros en tu dispositivo.`
        );
        Logger.info(`Sincronización parcial completada`, {
          prospectosSincronizados: syncedSuccessIds.size,
          rescatados: totalRescueSynced,
          fallidos: totalRescueFailed,
        });
        return "Sincronización parcial completada.";
      }

      if (totalRescueFailed > 0 && syncedSuccessIds.size === 0) {
        setSyncStatus("pending");
        showAlert(
          `No se pudieron sincronizar: ${rescueFailedReasons.join(", ")}. Tus datos están seguros en tu dispositivo.`
        );
        return "ERROR: Todos los prospectos fallaron individualmente.";
      }

      setSyncStatus("synced");
      setLastSyncTime(new Date().toLocaleTimeString());

      // Auto-refresh de nube (se omite cuando viene de needs_resync para evitar bucle infinito)
      if (!skipCloudRefresh) {
        setTimeout(() => {
          fetchSincronizadosNube();
        }, 500);
      }

      Logger.info(`Sincronización exitosa`, {
        prospectosSincronizados: syncedSuccessIds.size,
        rescatados: totalRescueSynced,
      });
      return "Sincronización exitosa con el servidor.";
    } catch (error) {
      console.error("Error al sincronizar:", error);
      setSyncStatus("pending");
      showAlert("Error de red al intentar sincronizar.");
      Logger.error(`Excepción durante la sincronización`, error);
      return "ERROR: Excepción durante la sincronización.";
    } finally {
      isSyncingRef.current = false;
    }
  };

  const fetchSincronizadosNube = async () => {
    const activeAdvisor = advisorRef.current || advisor;
    // API v16–v17: Advisor_Trainee y Training nunca pueden llamar a endpoints de perfiles (devuelven 404)
    if (activeAdvisor?.training) return;
    if (!isOnline) {
      showAlert("Sin conexión a internet. No se pueden cargar los prospectos de la nube.");
      return;
    }
    if (!activeAdvisor?.token) return;

    setIsFetchingCloud(true);
    try {
      const authHeaders = { Authorization: `Bearer ${activeAdvisor.token}` };

      // ============================================================
      // PASO 1: Obtener el ÍNDICE de perfiles (API v10+ — solo resumen)
      // GET /api/profiles → { profiles: [{ id, client_name, status, ... }] }
      // ============================================================
      const response = await apiFetch("/api/profiles", {
        method: "GET",
        headers: authHeaders,
      });

      if (response.status === 401 || response.status === 403 || response.status === 404) {
        Logger.warn(`Fetch nube rechazado (Sesión inválida)`, {
          status: response.status,
          url: "/api/profiles",
        });
        await logout("revoked");
        return;
      }

      if (response.status === 429) {
        showAlert("El servidor está ocupado (límite de peticiones). Intenta cargar tus ADNs nuevamente en unos segundos.");
        return;
      }

      if (response.ok) {
        const json = await response.json();
        const profilesList = json.profiles || json.data || [];

        // Separar perfiles sanos de los que necesitan resync
        const profilesOk: any[] = [];
        const profilesNeedResync: any[] = [];

        for (const p of profilesList) {
          if (p.needs_resync === true) {
            profilesNeedResync.push(p);
          } else {
            profilesOk.push(p);
          }
        }

        // --- Procesar resumen de perfiles sanos ---
        const mappedCloud = profilesOk.map((p: any) => {
          // WebKit safe date parsing
          let safeDate = new Date();
          if (p.created_at) {
            const sanitized = p.created_at.toString().replace(" ", "T");
            const parsed = new Date(sanitized);
            if (!isNaN(parsed.getTime())) safeDate = parsed;
          }

          let localStatus: "en_espera" | "descartado" | "cierre" = "en_espera";
          if (p.status === "completed") localStatus = "cierre";
          else if (p.status === "cancelled") localStatus = "descartado";

          // Mapear relationship del servidor (v16: incluye SuperAdmin y TeamLeader)
          const relationship = p.relationship || {};

          const mapped: ClienteGuardado = {
            id: p.id,
            serverId: p.id,
            nombre: p.client_name || "Sin Nombre",
            fechaCreacion: safeDate.toLocaleDateString("es-MX"),
            estatusAdquisicion: localStatus,
            accompanimentStatus: p.accompaniment_status || "unaccompanied",
            sincronizado: true,
            data: {
              referidos: unmapReferralsList(p.referrals || p.referidos || []),
            },
          };

          // "hecho para" — resuelve UUID vía mapa por perfil, equipoLiderRef o directorio cacheado
          // (corrige race condition al arrancar y soporta la excepción SuperAdmin para asesores expirados)
          if (relationship.created_for) {
            const resolvedId = resolveAdvisorId(relationship.created_for, p.id);
            mapped.asesorAsignado = { id: resolvedId, nombre: relationship.created_for };
            if (resolvedId) {
              rememberAdnAdvisor(p.id, mapped.asesorAsignado);
            }
          }
          // "hecho por" — el asesor ve quién se lo creó (líder o SuperAdmin)
          if (relationship.created_by) {
            mapped.creadoPor = relationship.created_by;
          }

          return mapped;
        });

        listaNubeRef.current = mappedCloud;
        setListaNube(mappedCloud);
        Logger.info(`ADNs de la nube cargados`, {
          total: profilesList.length,
          sanos: profilesOk.length,
          needsResync: profilesNeedResync.length,
        });

        // --- 1. Leer el archivo muerto actual (para anexar y rescatar) ---
        const rawArchive = await storage.getItem<string>("clientes_archive_db");
        let archiveDB: ClienteGuardado[] = rawArchive ? JSON.parse(rawArchive) : [];
        let archiveChanged = false;

        // --- PURGA SEGURA: Limpiar de local los prospectos que el servidor
        //     confirmó que tiene (profilesOk). Solo se borran locales que:
        //     1. Ya estaban marcados sincronizado: true
        //     2. Su serverId coincide con un perfil sano del servidor (NO needs_resync)
        //     Esto garantiza CERO pérdida de datos.
        const confirmedServerIds = new Set(profilesOk.map((p: any) => p.id));

        if (confirmedServerIds.size > 0) {
          setListaClientes((prev) => {
            console.log("PURGA SEGURA PREV LENGTH:", prev.length, prev);
            const cleaned = prev.filter((c) => {
              // Siempre conservar pendientes (no sincronizados)
              if (!c.sincronizado) return true;
              // Conservar si no tiene serverId (seguridad)
              if (!c.serverId) return true;
              // Conservar si el servidor NO lo tiene confirmado
              if (!confirmedServerIds.has(c.serverId)) return true;

              // El servidor confirma que tiene una copia sana → seguro purgar
              // ANTES DE PURGAR: Lo guardamos en el archivo muerto (Capa extra de redundancia)
              if (!archiveDB.some(arch => arch.serverId === c.serverId)) {
                archiveDB.push(c);
                archiveChanged = true;
              }
              return false;
            });

            if (cleaned.length !== prev.length) {
              storage.setItem("clientes_db", JSON.stringify(cleaned)).catch(console.error);
              if (archiveChanged) {
                storage.setItem("clientes_archive_db", JSON.stringify(archiveDB)).catch(console.error);
                archiveChanged = false; // Reset flag for next block
              }
            }
            listaClientesRef.current = cleaned;
            return cleaned;
          });
        }

        // --- 2. Procesar perfiles con needs_resync: true ---
        if (profilesNeedResync.length > 0) {
          let resyncCount = 0;
          let noLocalCopyCount = 0;
          let rescuedFromArchiveCount = 0;

          setListaClientes((prev) => {
            const updatedList = [...prev];

            profilesNeedResync.forEach((serverProfile) => {
              // Buscar en la lista principal (activa)
              const localMatchIndex = updatedList.findIndex(c => c.serverId === serverProfile.id);

              if (localMatchIndex !== -1) {
                // Existe copia activa: simplemente desmarcamos sincronizado
                resyncCount++;
                updatedList[localMatchIndex] = {
                  ...updatedList[localMatchIndex],
                  sincronizado: false
                };
              } else {
                // No existe copia activa, ¿ESTARÁ EN EL ARCHIVO MUERTO?
                const archiveMatchIndex = archiveDB.findIndex(c => c.serverId === serverProfile.id);
                if (archiveMatchIndex !== -1) {
                  // ¡RESCATE EXITOSO! Lo sacamos del archivo muerto y lo revivimos en la lista activa
                  rescuedFromArchiveCount++;
                  resyncCount++;
                  const rescuedClient = {
                    ...archiveDB[archiveMatchIndex],
                    sincronizado: false // Listo para subirse
                  };
                  updatedList.push(rescuedClient);
                  // Lo quitamos del archivo porque ya está vivo otra vez
                  archiveDB.splice(archiveMatchIndex, 1);
                  archiveChanged = true;
                } else {
                  // Verdaderamente no tenemos copia ni activa ni muerta
                  noLocalCopyCount++;
                }
              }
            });

            // Persistir la lista actualizada si hubo resyncs o rescates
            if (resyncCount > 0) {
              storage.setItem("clientes_db", JSON.stringify(updatedList)).catch(console.error);
              if (archiveChanged) {
                storage.setItem("clientes_archive_db", JSON.stringify(archiveDB)).catch(console.error);
              }
            }
            listaClientesRef.current = updatedList;
            return updatedList;
          });

          // Disparar re-sincronización automática para subir las copias locales.
          // IMPORTANTE: skipCloudRefresh = true para evitar bucle infinito
          // (resync → forceSync → fetchNube → resync → forceSync → ...)
          if (resyncCount > 0) {
            setTimeout(() => {
              forceSync(undefined, true);
            }, 1500);
          }
        }
      } else {
        showAlert(`No se pudieron obtener los datos (Status: ${response.status}).`);
      }
    } catch (e: any) {
      console.error("Error al obtener la nube:", e);
      showAlert(`Error al cargar los datos de la nube: ${e.message || "Fallo de red"}`);
    } finally {
      setIsFetchingCloud(false);
    }
  };

  const toggleOnlineSimulation = () => {
    if (!__DEV__) return;
    setIsOnline((prev) => !prev);
  };

  // --- HELPER: Limpieza completa del formulario activo en memoria ---
  const resetWorkingFormState = (options?: NuevoAnalisisOptions) => {
    updateCurrentClientId(null);
    updateCurrentServerId(null);
    if (options && "asesorAsignado" in options) {
      setAsesorSeleccionadoGlobal(options.asesorAsignado ?? null);
    } else if (!options?.preserveAsesor) {
      setAsesorSeleccionadoGlobal(null);
    }
    setNombreCliente("");
    setPerfil(initialPerfil);
    setHijos([]);
    setJubilacion(initialJubilacion);
    setActivos(initialActivos);
    setPasivos(initialPasivos);
    setSeguros(initialSeguros);
    setIngresos(initialIngresos);
    setGastosBasicos(initialGastosBasicos);
    setGastosVariables(initialGastosVariables);
    setFallecimiento(initialFallecimiento);
    setDetalle(initialDetalle);
    setCita(initialCita);
    setReferidos([]);
    setNotas("");
    setPiramideLevels([...INITIAL_PIRAMIDE_LEVELS]);
    setPendingDraftAlert(false);
  };

  // --- HELPER: Persistencia endurecida de sesión (ventana 24h + reloj monotónico + accessExpiresAt) ---
  const persistSessionSnapshot = async (
    user: Advisor,
    loginTime: number,
    lastSeenAt: number,
    expiresAt: string | null,
    options?: { serverClockOffsetMs?: number; resetClockBaseline?: boolean }
  ) => {
    const safeLastSeen = Math.max(loginTime, lastSeenAt);
    sessionLoginTimeRef.current = loginTime;
    sessionLastSeenAtRef.current = safeLastSeen;
    if (typeof options?.serverClockOffsetMs === "number" && Number.isFinite(options.serverClockOffsetMs)) {
      serverClockOffsetMsRef.current = options.serverClockOffsetMs;
    }

    const sessionData = {
      user,
      loginTime,
      lastSeenAt: safeLastSeen,
      accessExpiresAt: expiresAt,
      serverClockOffsetMs: serverClockOffsetMsRef.current,
      sessionVersion: APP_SESSION_VERSION,
    };

    await secureStorage.setItem("advisor_session", JSON.stringify(sessionData));
    await recordMonotonicTimestamp(safeLastSeen, options?.resetClockBaseline === true);
  };

  // --- HELPER: Purga local por cuenta ante revocación (403 en login o sesión revocada) ---
  const purgeAccountPendingData = async (email?: string) => {
    const pendingKey = getPendingClientsKeyForAccount(email);
    const emailHash = getAccountStorageHash(email);
    if (pendingKey) {
      await storage.removeItem(pendingKey).catch(() => {});
    }
    try {
      const currentOwner = await storage.getItem<string>(CLIENTS_DB_OWNER_KEY);
      if (!currentOwner || (emailHash && currentOwner === emailHash)) {
        await storage.removeItem("clientes_db").catch(() => {});
        await storage.removeItem(CLIENTS_DB_OWNER_KEY).catch(() => {});
      }
    } catch {
      await storage.removeItem("clientes_db").catch(() => {});
      await storage.removeItem(CLIENTS_DB_OWNER_KEY).catch(() => {});
    }
  };

  // --- HELPER: Purga integral de artefactos sensibles en disco ---
  const purgeSensitiveStorage = async (
    reason: LogoutReason,
    activeAdvisor?: Advisor | null
  ) => {
    const activeEmail = activeAdvisor?.email;
    const pendingKey = getPendingClientsKeyForAccount(activeEmail);

    // 1. Siempre eliminar credenciales, cachés, archivo muerto, borradores y logs locales
    await Promise.allSettled([
      secureStorage.removeItem("advisor_session"),
      storage.removeItem("clientes_archive_db"),
      storage.removeItem("emergency_backup_v1"),
      storage.removeItem("draft_prospect_v1"),
      storage.removeItem("advisors_directory_cache"),
      storage.removeItem("adn_advisor_map"),
      Logger.clearLogs(),
    ]);

    advisorsDirectoryRef.current = {};
    adnAdvisorMapRef.current = {};

    // 2. Política diferenciada para `clientes_db`:
    //    - Revocación confirmada (401/403/404, access_expires_at vencido o manipulación de reloj):
    //      PURGA TOTAL (cero retención de cartera local).
    //    - Logout manual o vencimiento rutinario de 24h offline (ej. fin de semana):
    //      expulsar sesión y limpiar disco general, pero aislar únicamente prospectos no sincronizados
    //      bajo clave de la cuenta (`clientes_pending_<hash>`) para evitar pérdida de citas en campo
    //      de asesores activos. Si su cuenta está revocada, el siguiente login 403 los purga al instante.
    if (reason === "revoked") {
      await Promise.allSettled([
        storage.removeItem("clientes_db"),
        storage.removeItem(CLIENTS_DB_OWNER_KEY),
        pendingKey ? storage.removeItem(pendingKey) : Promise.resolve(),
      ]);
    } else {
      let unsyncedOnly: ClienteGuardado[] = [];
      if (!activeAdvisor?.training) {
        let sourceList = listaClientesRef.current;
        if (sourceList.length === 0) {
          try {
            const [rawDb, storedOwner] = await Promise.all([
              storage.getItem<string>("clientes_db"),
              storage.getItem<string>(CLIENTS_DB_OWNER_KEY),
            ]);
            const emailHash = getAccountStorageHash(activeEmail);
            if (rawDb && (!storedOwner || !emailHash || storedOwner === emailHash)) {
              const parsedDb = JSON.parse(rawDb);
              if (Array.isArray(parsedDb)) sourceList = parsedDb;
            }
          } catch {
            sourceList = [];
          }
        }
        unsyncedOnly = sourceList.filter((c) => c && !c.sincronizado);
      }

      await Promise.allSettled([
        storage.removeItem("clientes_db"),
        storage.removeItem(CLIENTS_DB_OWNER_KEY),
      ]);
      if (unsyncedOnly.length > 0 && pendingKey) {
        await storage.setItem(pendingKey, JSON.stringify(unsyncedOnly)).catch(() => {});
      } else if (pendingKey) {
        await storage.removeItem(pendingKey).catch(() => {});
      }
    }

    // 3. Limpiar memoria de clientes/estado y notificar limpieza nativa a Tauri (preservando device_tokens v19)
    listaClientesRef.current = [];
    setListaClientes([]);
    await wipeNativeStorage({ preserveDeviceTokens: true }).catch(() => {});
  };

  // INIT (UNIFICADO, ENDURECIDO — VENTANA OFFLINE 24H + ANTI-CLOCK-ROLLBACK)
  useEffect(() => {
    const init = async () => {
      try {
        // 0. API Desktop v19: limpiar clave obsoleta vigadn_device_id y backup legacy de migración
        await cleanupLegacyDeviceId().catch(() => {});
        await storage.removeItem("emergency_backup_v1").catch(() => {});

        // 1. Cargar y validar sesión desde almacenamiento seguro
        const storedSession = await secureStorage.getItem("advisor_session");
        let authenticatedUser: Advisor | null = null;

        if (storedSession) {
          let parsedSession: any = null;
          try {
            parsedSession = JSON.parse(storedSession);
          } catch {
            parsedSession = null;
          }

          const candidateUser = parsedSession?.user ?? null;
          const sessionVersion = parsedSession?.sessionVersion;

          // Rechazar sesiones corruptas, sin objeto `.user`, o con payload DEV-MODE inyectado en producción
          if (!candidateUser || !candidateUser.token || isForbiddenDevPayload(candidateUser)) {
            await purgeSensitiveStorage("revoked", candidateUser);
          } else if (sessionVersion !== APP_SESSION_VERSION) {
            console.warn(`Sesión antigua (v${sessionVersion ?? "legacy"}) detectada. Se requiere v${APP_SESSION_VERSION}. Forzando re-autenticación.`);
            await secureStorage.removeItem("advisor_session");
            await Promise.allSettled([
              storage.removeItem("clientes_archive_db"),
              storage.removeItem("draft_prospect_v1"),
              storage.removeItem("advisors_directory_cache"),
              storage.removeItem("adn_advisor_map"),
            ]);
          } else if (__DEV__ && isDevModeAdvisor(candidateUser)) {
            // Solo permitido en __DEV__ === true
            const now = Date.now();
            sessionLoginTimeRef.current = now;
            sessionLastSeenAtRef.current = now;
            authenticatedUser = candidateUser;
          } else {
            // Evaluación estricta de ventana offline (24h máx) + detección de manipulación del reloj
            const offlineEval = await evaluateOfflineWindow({
              loginTime: parsedSession.loginTime,
              sessionLastSeenAt: parsedSession.lastSeenAt,
            });

            const persistedOffsetMs =
              typeof parsedSession.serverClockOffsetMs === "number" &&
              Number.isFinite(parsedSession.serverClockOffsetMs)
                ? parsedSession.serverClockOffsetMs
                : 0;
            const estimatedServerNow = Date.now() + persistedOffsetMs;

            const persistedExpiresAt: string | null =
              typeof parsedSession.accessExpiresAt === "string" && parsedSession.accessExpiresAt.trim()
                ? parsedSession.accessExpiresAt
                : null;
            const isAccessCutoffPassed = Boolean(
              persistedExpiresAt && new Date(persistedExpiresAt).getTime() <= estimatedServerNow
            );

            if (!offlineEval.valid || isAccessCutoffPassed) {
              console.warn(
                `Sesión invalidada en arranque (${isAccessCutoffPassed ? "access_expires_at" : offlineEval.reason}).`
              );
              const purgeReason: LogoutReason =
                isAccessCutoffPassed || offlineEval.reason === "clock_rollback"
                  ? "revoked"
                  : "expired";
              await purgeSensitiveStorage(purgeReason, candidateUser);
            } else {
              // Limpiar nombres legacy derivados del email (antes del @)
              const emailPrefix = candidateUser.email?.split("@")[0] || "";
              if (candidateUser.nombre && candidateUser.nombre === emailPrefix) {
                candidateUser.nombre = "";
              }
              const now = Date.now();
              sessionLoginTimeRef.current = parsedSession.loginTime;
              sessionLastSeenAtRef.current = Math.max(now, offlineEval.lastKnownMs);
              serverClockOffsetMsRef.current = persistedOffsetMs;
              await recordMonotonicTimestamp(now);

              if (persistedExpiresAt) {
                accessExpiresAtRef.current = persistedExpiresAt;
                setAccessExpiresAt(persistedExpiresAt);
              }

              authenticatedUser = candidateUser;
            }
          }
        }

        if (authenticatedUser) {
          advisorRef.current = authenticatedUser;
          setAdvisor(authenticatedUser);
          setUserName(authenticatedUser.nombre);
          syncTauriUpdaterForAdvisor(authenticatedUser);

          // 2. Cargar DB Local aislada por cuenta y cachés de directorio (solo con sesión válida)
          const accountHash = getAccountStorageHash(authenticatedUser.email);
          const pendingKey = getPendingClientsKeyForAccount(authenticatedUser.email);
          let loadedClients: ClienteGuardado[] = [];

          try {
            const [storedDB, storedOwner, stashedPending] = await Promise.all([
              storage.getItem<string>("clientes_db"),
              storage.getItem<string>(CLIENTS_DB_OWNER_KEY),
              pendingKey ? storage.getItem<string>(pendingKey) : Promise.resolve(null),
            ]);

            if (storedDB && (!storedOwner || !accountHash || storedOwner === accountHash)) {
              const parsedDB = JSON.parse(storedDB);
              if (Array.isArray(parsedDB)) {
                loadedClients = parsedDB;
              }
            }

            if (stashedPending) {
              const parsedStashed = JSON.parse(stashedPending);
              if (Array.isArray(parsedStashed) && parsedStashed.length > 0) {
                const existingIds = new Set(loadedClients.map((c) => c.id));
                const merged = [
                  ...loadedClients,
                  ...parsedStashed.filter((c: any) => c && c.id && !existingIds.has(c.id)),
                ];
                loadedClients = merged;
                await storage.setItem("clientes_db", JSON.stringify(merged));
              }
              if (pendingKey) {
                await storage.removeItem(pendingKey).catch(() => {});
              }
            }

            if (loadedClients.length > 0) {
              listaClientesRef.current = loadedClients;
              setListaClientes(loadedClients);
            }
            if (accountHash) {
              await storage.setItem(CLIENTS_DB_OWNER_KEY, accountHash).catch(() => {});
            }
          } catch (e) {
            console.error("Error al cargar clientes locales:", e);
          }

          try {
            const storedDir = await storage.getItem<string>("advisors_directory_cache");
            if (storedDir) advisorsDirectoryRef.current = JSON.parse(storedDir) || {};
            const storedAdnMap = await storage.getItem<string>("adn_advisor_map");
            if (storedAdnMap) adnAdvisorMapRef.current = JSON.parse(storedAdnMap) || {};
          } catch (e) {
            console.warn("Error cargando caché de directorio de asesores:", e);
          }

          // 3. Cargar Borrador (Draft Snapshot) solo con sesión válida
          const storedDraft = await storage.getItem<string>("draft_prospect_v1");
          if (storedDraft) {
            try {
              const draftObj = JSON.parse(storedDraft);

              const isEmptyDraft = !draftObj.currentClientId &&
                !(draftObj.nombreCliente?.trim()) &&
                !(draftObj.perfil?.telefono?.trim()) &&
                !(draftObj.perfil?.ocupacion?.trim());

              if (isEmptyDraft) {
                storage.removeItem("draft_prospect_v1");
              } else {
                if (draftObj.currentClientId !== undefined) updateCurrentClientId(draftObj.currentClientId);
                if (draftObj.currentClientId && draftObj.currentServerId !== undefined) {
                  updateCurrentServerId(draftObj.currentServerId);
                } else {
                  updateCurrentServerId(null);
                }
                if (!draftObj.currentClientId && draftObj.asesorSeleccionadoGlobal) {
                  setAsesorSeleccionadoGlobal(draftObj.asesorSeleccionadoGlobal);
                }
                if (draftObj.nombreCliente) setNombreCliente(draftObj.nombreCliente);
                if (draftObj.perfil) setPerfil(draftObj.perfil);
                if (draftObj.hijos) setHijos(draftObj.hijos);
                if (draftObj.jubilacion) setJubilacion(draftObj.jubilacion);
                if (draftObj.activos) setActivos(draftObj.activos);
                if (draftObj.pasivos) setPasivos(draftObj.pasivos);
                if (draftObj.seguros) setSeguros(draftObj.seguros);
                if (draftObj.ingresos) setIngresos(draftObj.ingresos);
                if (draftObj.gastosBasicos) setGastosBasicos(draftObj.gastosBasicos);
                if (draftObj.gastosVariables) setGastosVariables(draftObj.gastosVariables);
                if (draftObj.fallecimiento) setFallecimiento(draftObj.fallecimiento);
                if (draftObj.detalle) setDetalle(draftObj.detalle);
                if (draftObj.cita) setCita(draftObj.cita);
                if (draftObj.referidos) setReferidos(draftObj.referidos);
                if (draftObj.notas) setNotas(draftObj.notas);
                if (Array.isArray(draftObj.piramideLevels) && draftObj.piramideLevels.length > 0) {
                  setPiramideLevels(draftObj.piramideLevels);
                }

                setPendingDraftAlert(true);
              }
            } catch (e) {
              console.error("Error parsing draft", e);
            }
          }
        } else {
          // Sin sesión válida: nunca cargar PII en memoria, limpiar borrador residual y token del updater Tauri
          clearUpdaterSessionWithTauri().catch(() => {});
          const staleDraft = await storage.getItem<string>("draft_prospect_v1").catch(() => null);
          if (staleDraft) {
            await storage.removeItem("draft_prospect_v1").catch(() => {});
          }
        }
      } catch (e) {
        console.error("Error init", e);
      } finally {
        setIsInitialized(true);
      }
    };
    init();
  }, []);

  // Mostrar la alerta de draft recuperado SOLO si ya están logueados
  useEffect(() => {
    if (advisor && pendingDraftAlert) {
      setTimeout(() => {
        showAlert("Borrador Recuperado: Se ha restaurado la información del prospecto que no habías guardado.");
      }, 500); // Pequeño retraso para que ocurra después de cualquier transición de pantalla
      setPendingDraftAlert(false);
    }
  }, [advisor, pendingDraftAlert]);

  // AUTO-FETCH: Al arrancar la app, si el usuario está autenticado y no es
  // de capacitación, traer automáticamente los prospectos de la nube.
  useEffect(() => {
    if (isInitialized && advisor && !advisor.training && (!__DEV__ || !isDevModeAdvisor(advisor)) && isOnline) {
      const timer = setTimeout(() => {
        fetchSincronizadosNube();
      }, 2000);
      return () => clearTimeout(timer);
    }
  }, [isInitialized, advisor]);

  // Hidratación reactiva: si `equipoLider` llega después de `listaNube`, completar `asesorAsignado.id`
  useEffect(() => {
    if (equipoLider.length === 0) return;
    setListaNube((prev) => {
      let changed = false;
      const next = prev.map((c) => {
        if (c.asesorAsignado?.nombre && !c.asesorAsignado.id) {
          const resolvedId = resolveAdvisorId(c.asesorAsignado.nombre, c.serverId);
          if (resolvedId) {
            changed = true;
            const updated = { id: resolvedId, nombre: c.asesorAsignado.nombre };
            rememberAdnAdvisor(c.serverId, updated);
            return { ...c, asesorAsignado: updated };
          }
        }
        return c;
      });
      if (changed) {
        listaNubeRef.current = next;
        return next;
      }
      return prev;
    });
  }, [equipoLider]);

  // LOGIN (INTEGRADO CON BACKEND — API Desktop v19)
  const login = async (
    email: string,
    pass: string,
  ): Promise<{ success: boolean; error?: string }> => {
    try {
      const devicePayload = await getLoginDevicePayload(email);
      const loginBody: Record<string, string> = {
        email,
        password: pass,
      };
      if (devicePayload.device_token) loginBody.device_token = devicePayload.device_token;
      if (devicePayload.device_name) loginBody.device_name = devicePayload.device_name;
      if (devicePayload.os) loginBody.os = devicePayload.os;
      if (devicePayload.app_version) loginBody.app_version = devicePayload.app_version;

      const response = await apiFetch("/api/login?api=true", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(loginBody),
      });

      if (response.ok) {
        const data = await response.json();

        // API Desktop v19: guardar device_token emitido por el servidor por cuenta
        if (typeof data.device_token === "string") {
          await saveDeviceTokenForUser(email, data.device_token);
        }

        Logger.info(`Login exitoso`, { email });

        const redirectPath =
          typeof data.redirect === "string" ? data.redirect.trim().toLowerCase() : "";
        const isTrainingUser = data.training === true;
        const isLeaderUser = !isTrainingUser && data.is_leader === true;
        const isAdminUser =
          isLeaderUser &&
          (redirectPath === "/admin" || redirectPath.startsWith("/admin/"));
        const canSendReportsFlag = isRedirectAllowedForAppReports(
          redirectPath,
          isTrainingUser,
          isLeaderUser
        );

        const user: Advisor = {
          id: "ADV-" + Math.floor(Math.random() * 1000),
          nombre: data.name || "",
          email: email,
          token: data.token,
          training: isTrainingUser,
          isLider: isLeaderUser,
          isAdmin: isAdminUser,
          redirect: redirectPath || undefined,
          canSendReports: canSendReportsFlag,
        };

        const now = Date.now();
        const serverDateMs = parseServerDateHeaderMs(response.headers);
        const computedOffsetMs = serverDateMs ? serverDateMs - now : 0;

        // Restaurar únicamente prospectos pendientes pertenecientes a esta cuenta
        const accountHash = getAccountStorageHash(email);
        const pendingKey = getPendingClientsKeyForAccount(email);
        let restoredClients: ClienteGuardado[] = [];
        try {
          const [existingDb, existingOwner, stashedPending] = await Promise.all([
            storage.getItem<string>("clientes_db"),
            storage.getItem<string>(CLIENTS_DB_OWNER_KEY),
            pendingKey ? storage.getItem<string>(pendingKey) : Promise.resolve(null),
          ]);

          if (existingDb && (!existingOwner || !accountHash || existingOwner === accountHash)) {
            const parsed = JSON.parse(existingDb);
            if (Array.isArray(parsed)) restoredClients = parsed;
          } else if (existingDb && existingOwner && accountHash && existingOwner !== accountHash) {
            // Había datos locales de otra cuenta sin aislar: nunca exponerlos al nuevo usuario
            await storage.removeItem("clientes_db").catch(() => {});
          }

          if (stashedPending) {
            const parsedStashed = JSON.parse(stashedPending);
            if (Array.isArray(parsedStashed) && parsedStashed.length > 0) {
              const existingIds = new Set(restoredClients.map((c) => c.id));
              restoredClients = [
                ...restoredClients,
                ...parsedStashed.filter((c: any) => c && c.id && !existingIds.has(c.id)),
              ];
            }
            if (pendingKey) {
              await storage.removeItem(pendingKey).catch(() => {});
            }
          }

          listaClientesRef.current = restoredClients;
          setListaClientes(restoredClients);
          if (restoredClients.length > 0) {
            await storage.setItem("clientes_db", JSON.stringify(restoredClients));
          }
          if (accountHash) {
            await storage.setItem(CLIENTS_DB_OWNER_KEY, accountHash).catch(() => {});
          }
        } catch (e) {
          console.warn("No se pudieron restaurar pendientes de la cuenta:", e);
        }

        try {
          const [storedDir, storedAdnMap] = await Promise.all([
            storage.getItem<string>("advisors_directory_cache"),
            storage.getItem<string>("adn_advisor_map"),
          ]);
          if (storedDir) advisorsDirectoryRef.current = JSON.parse(storedDir) || {};
          if (storedAdnMap) adnAdvisorMapRef.current = JSON.parse(storedAdnMap) || {};
        } catch (e) {
          console.warn("Error cargando caché de directorio de asesores en login:", e);
        }

        accessExpiresAtRef.current = null;
        setAccessExpiresAt(null);
        lastOnlineValidatedAtRef.current = now;
        advisorRef.current = user;
        setAdvisor(user);
        setUserName(user.nombre);

        await persistSessionSnapshot(user, now, now, null, {
          serverClockOffsetMs: computedOffsetMs,
          resetClockBaseline: true,
        });
        syncTauriUpdaterForAdvisor(user);
        return { success: true };
      } else {
        if (response.status === 429) {
          Logger.warn(`Intento de login limitado por rate limit (429)`, { email });
          return { success: false, error: "rate_limited" };
        }

        // Si la cuenta tiene periodo vencido/revocado (403), purgar de inmediato cualquier pendiente local de esa cuenta
        if (response.status === 403) {
          clearUpdaterSessionWithTauri().catch(() => {});
          await purgeAccountPendingData(email).catch(() => {});
          await Promise.allSettled([
            storage.removeItem("clientes_archive_db"),
            storage.removeItem("draft_prospect_v1"),
            Logger.clearLogs(),
          ]);
        }

        try {
          const errorData = await response.json();
          if (errorData && errorData.error) {
            Logger.warn(`Intento de login fallido`, { email, error: errorData.error });
            return { success: false, error: errorData.error };
          }
        } catch {
          // Fallback a códigos de estado si no hay JSON
        }

        Logger.warn(`Intento de login fallido`, { email, status: response.status });

        if (response.status === 401)
          return { success: false, error: "invalid_credentials" };
        if (response.status === 403)
          return { success: false, error: "employment_period_ended" };
        if (response.status === 422)
          return { success: false, error: "missing_required_fields" };

        return { success: false, error: "server_error" };
      }
    } catch (error: any) {
      console.error("Login error:", error);
      Logger.error(`Excepción en login`, error);
      return { success: false, error: "Error de red al conectar al servidor" };
    }
  };

  const bypassLoginForDev = async (role: 'lider' | 'admin' | 'asesor' | 'training' = 'asesor') => {
    // Seguridad: completamente eliminado/deshabilitado en builds de producción (__DEV__ === false)
    if (!__DEV__) return;

    const devUser: Advisor = {
      id: "DEV-MODE",
      nombre: `Desarrollador (${role})`,
      email: "dev@local.host",
      token: "dev-fake-token",
      training: role === 'training',
      isLider: role === 'lider' || role === 'admin',
      isAdmin: role === 'admin',
      canSendReports: true,
    };

    const now = Date.now();
    advisorRef.current = devUser;
    setAdvisor(devUser);
    setUserName(devUser.nombre);
    clearUpdaterSessionWithTauri().catch(() => {});
    await persistSessionSnapshot(devUser, now, now, null);
  };

  const logout = async (reason: LogoutReason = "manual") => {
    Logger.info(`Usuario hizo logout`, { reason });
    // API v15–v17: Invalidar sesión en el servidor para todos los roles (incluyendo Advisor_Trainee y Training)
    const activeAdvisor = advisorRef.current;
    const tokenToInvalidate = activeAdvisor?.token;
    const shouldNotifyServer = Boolean(
      tokenToInvalidate && isOnline && (!__DEV__ || !isDevModeAdvisor(activeAdvisor))
    );
    advisorRef.current = null;
    sessionLoginTimeRef.current = null;
    sessionLastSeenAtRef.current = null;
    serverClockOffsetMsRef.current = 0;
    lastOnlineValidatedAtRef.current = 0;
    validateInFlightRef.current = null;
    clearUpdaterSessionWithTauri().catch(() => {});

    if (shouldNotifyServer && tokenToInvalidate) {
      try {
        await apiFetch(
          "/api/logout",
          {
            method: "POST",
            headers: { Authorization: `Bearer ${tokenToInvalidate}` },
          },
          { maxRetries: 1 }
        );
      } catch (e) {
        console.warn("No se pudo invalidar la sesión en el servidor:", e);
      }
    }

    // Limpieza total en memoria (sesión, nube, equipo, formulario activo)
    setAdvisor(null);
    setUserName("");
    listaNubeRef.current = [];
    setListaNube([]);
    equipoLiderRef.current = [];
    setEquipoLider([]);
    setIsLider(false);
    accessExpiresAtRef.current = null;
    setAccessExpiresAt(null);
    resetWorkingFormState();

    // Purga diferenciada en disco (total en revocación/expiración; aislada por cuenta en logout manual)
    await purgeSensitiveStorage(reason, activeAdvisor);
  };

  const MIN_ONLINE_VALIDATE_COOLDOWN_MS = 60 * 1000; // 60s anti-tormenta para focus/visibilitychange/PDF

  const validateSession = async (options?: { forceNetwork?: boolean }): Promise<boolean> => {
    const forceNetwork = options?.forceNetwork !== false;

    const runValidation = async (): Promise<boolean> => {
      const activeAdvisor = advisorRef.current || advisor;
      if (!activeAdvisor?.token) return false;

      // Bloqueo defensivo si se detectara payload DEV-MODE fuera de desarrollo
      if (isForbiddenDevPayload(activeAdvisor)) {
        await logout("revoked");
        return false;
      }

      // DEV MODE BYPASS (eliminado por completo en compilaciones de producción)
      if (__DEV__ && isDevModeAdvisor(activeAdvisor)) return true;

      // 1. Enforcement local inmediato de accessExpiresAt usando reloj estimado del servidor
      const estimatedServerNow = Date.now() + serverClockOffsetMsRef.current;
      if (accessExpiresAtRef.current && new Date(accessExpiresAtRef.current).getTime() <= estimatedServerNow) {
        Alert.alert("Sesión Terminada", "Tu periodo de acceso ha concluido.");
        await logout("revoked");
        return false;
      }

      // 2. Evaluación estricta en vivo de la ventana offline (24h) y detección de retroceso de reloj local
      const offlineEval = await evaluateOfflineWindow({
        loginTime: sessionLoginTimeRef.current,
        sessionLastSeenAt: sessionLastSeenAtRef.current,
      });

      if (!offlineEval.valid) {
        if (offlineEval.reason === "clock_rollback") {
          Logger.warn(`Manipulación de reloj detectada durante validación de sesión`, {
            email: activeAdvisor.email,
          });
          Alert.alert(
            "Sesión Terminada",
            "Se detectó una inconsistencia en la fecha u hora del dispositivo. Inicia sesión nuevamente."
          );
          await logout("revoked");
          return false;
        }

        Logger.warn(`Ventana máxima offline de 24 horas excedida`, {
          email: activeAdvisor.email,
          reason: offlineEval.reason,
        });
        Alert.alert(
          "Sesión Expirada",
          "Han pasado más de 24 horas sin validar tu acceso en línea. Conéctate a internet e inicia sesión nuevamente."
        );
        await logout("expired");
        return false;
      }

      // 3. Sin conexión: permitir acceso únicamente dentro de la ventana de 24h recién verificada
      if (!isOnline) {
        const now = Date.now();
        sessionLastSeenAtRef.current = Math.max(now, offlineEval.lastKnownMs);
        await recordMonotonicTimestamp(now);
        try {
          if (sessionLoginTimeRef.current) {
            await persistSessionSnapshot(
              activeAdvisor,
              sessionLoginTimeRef.current,
              sessionLastSeenAtRef.current,
              accessExpiresAtRef.current
            );
          }
        } catch {
          // Ignorar error aislado de escritura
        }
        return true;
      }

      // 3b. Cooldown para disparadores frecuentes (Alt-Tab / Zoom / generación PDF):
      //     evita tormentas de peticiones y errores 429 si ya validamos online hace < 60s.
      if (
        !forceNetwork &&
        lastOnlineValidatedAtRef.current > 0 &&
        Date.now() - lastOnlineValidatedAtRef.current < MIN_ONLINE_VALIDATE_COOLDOWN_MS
      ) {
        return true;
      }

      try {
        // 4. Intentar primero validación nativa desde Tauri (Rust con TLS pinning) si está disponible
        let status = 0;
        let parsedCutoff: string | null | undefined = undefined;
        let serverDateMs: number | null = null;

        const tauriCheck = await verifySessionWithTauri(activeAdvisor.token);
        if (tauriCheck) {
          status = tauriCheck.status;
          parsedCutoff = tauriCheck.access_expires_at ?? null;
          serverDateMs = typeof tauriCheck.server_time_ms === "number" ? tauriCheck.server_time_ms : null;
        } else {
          const response = await apiFetch("/api/me/access-status", {
            method: "GET",
            headers: {
              Authorization: `Bearer ${activeAdvisor.token}`,
            },
          });
          status = response.status;
          serverDateMs = parseServerDateHeaderMs(response.headers);

          if (response.ok) {
            try {
              const data = await response.json();
              parsedCutoff = data?.access_expires_at || null;
            } catch {
              parsedCutoff = accessExpiresAtRef.current;
            }
          }
        }

        // Auth middleware devuelve 404 text/plain (o 401/403) si la sesión fue revocada o venció
        if (status === 404 || status === 401 || status === 403) {
          Logger.warn(`Validación de sesión fallida (token revocado/vencido)`, {
            status,
            email: activeAdvisor.email,
          });
          Alert.alert(
            "Error de Autenticación",
            `El servidor denegó tu sesión (Código: ${status}). Saliendo...`
          );
          await logout("revoked");
          return false;
        }

        // Rate limit persistente: mantener sesión local dentro de la ventana de 24h
        if (status === 429) {
          Logger.warn(`Validación de sesión limitada por 429; conservando sesión en caché`);
          return true;
        }

        if (status >= 200 && status < 300) {
          const now = Date.now();
          const cutoff = parsedCutoff ?? null;
          accessExpiresAtRef.current = cutoff;
          setAccessExpiresAt(cutoff);

          // Calibrar offset con el servidor (si envió header Date) para evaluar `access_expires_at`
          // contra la hora real del servidor sin bloquear equipos con desfase leve de Windows/NTP.
          const nextOffsetMs = serverDateMs ? serverDateMs - now : serverClockOffsetMsRef.current;
          serverClockOffsetMsRef.current = nextOffsetMs;
          const authoritativeNow = serverDateMs ?? (now + nextOffsetMs);

          if (cutoff && new Date(cutoff).getTime() <= authoritativeNow) {
            Alert.alert("Sesión Terminada", "Tu periodo de acceso ha concluido.");
            await logout("revoked");
            return false;
          }

          lastOnlineValidatedAtRef.current = now;

          Logger.info(`Sesión validada correctamente`, {
            status,
            email: activeAdvisor.email,
            urlSolicitada: "/api/me/access-status",
            metodo: "GET",
          });

          // Renovar ventana offline de 24 horas y persistir accessExpiresAt
          try {
            await persistSessionSnapshot(activeAdvisor, now, now, cutoff, {
              serverClockOffsetMs: nextOffsetMs,
            });
          } catch {
            // Ignorar error puramente de escritura
          }
        }

        return true;
      } catch (e: any) {
        // Fallo de red o servidor bloqueado: ya validamos en el paso 2 que está dentro de 24h y sin rollback
        console.warn(
          "Fallo en la red o servidor no disponible. Permitiendo acceso offline acotado (máx. 24h).",
          e?.message
        );
        const now = Date.now();
        sessionLastSeenAtRef.current = Math.max(now, offlineEval.lastKnownMs);
        await recordMonotonicTimestamp(now);
        return true;
      }
    };

    // Deduplicación de llamadas concurrentes (evita doble /api/me/access-status en arranque/login)
    if (validateInFlightRef.current) {
      return validateInFlightRef.current;
    }

    const promise = runValidation().finally(() => {
      validateInFlightRef.current = null;
    });
    validateInFlightRef.current = promise;
    return promise;
  };

  const verificarLider = async () => {
    const activeAdvisor = advisorRef.current || advisor;
    if (!activeAdvisor?.token) return;

    // API v16–v17: Advisor_Trainee y Training nunca pueden llamar a /api/profile-advisors ni /api/team
    if (activeAdvisor.training) {
      setIsLider(false);
      updateEquipoLider([]);
      return;
    }

    // DEV MODE BYPASS (eliminado por completo en compilaciones de producción)
    if (__DEV__ && isDevModeAdvisor(activeAdvisor)) {
      setIsLider(activeAdvisor.isLider === true);
      if (activeAdvisor.isLider) {
        updateEquipoLider([
          { id: "123e4567-e89b-12d3-a456-426614174000", nombre: "Mock Asesor Dev" },
        ]);
      } else {
        updateEquipoLider([]);
      }
      return;
    }

    if (!isOnline) {
      setIsLider(activeAdvisor.isLider === true);
      return;
    }

    // API Desktop v16: usar GET /api/profile-advisors
    if (activeAdvisor.isLider) {
      setIsLider(true);
      try {
        const res = await apiFetch("/api/profile-advisors", {
          method: "GET",
          headers: { Authorization: `Bearer ${activeAdvisor.token}` },
        });
        if (res.status === 200) {
          const data = await res.json();
          const rawAdvisors = Array.isArray(data?.advisors) ? data.advisors : [];
          updateEquipoLider(rawAdvisors.map((m: any) => ({ id: m.id, nombre: m.name })));
        } else if (res.status === 401 || res.status === 403 || res.status === 404) {
          Logger.warn(`GET /api/profile-advisors devolvió ${res.status}`, { email: activeAdvisor.email });
          // Desambiguar si el rechazo proviene de una sesión revocada
          await validateSession();
        } else {
          // En errores transitorios (429/5xx) conservar la lista previamente cargada
          Logger.warn(`Fallo transitorio en /api/profile-advisors`, { status: res.status });
        }
      } catch (e) {
        Logger.warn(`Error de red en /api/profile-advisors`, e);
      }
    } else {
      setIsLider(false);
      updateEquipoLider([]);
    }
  };

  // Disparar verificación de líder cuando el usuario inicia sesión (o se carga de storage)
  useEffect(() => {
    if (advisor) {
      verificarLider();
    }
  }, [advisor]);

  // Enforcement local inmediato del cutoff de acceso
  useEffect(() => {
    accessExpiresAtRef.current = accessExpiresAt;
    if (!advisor?.token || (__DEV__ && isDevModeAdvisor(advisor)) || !accessExpiresAt) return;
    if (new Date(accessExpiresAt).getTime() <= Date.now() + serverClockOffsetMsRef.current) {
      console.warn("Acceso revocado (Offline Enforce)");
      Alert.alert("Sesión Terminada", "Tu periodo de acceso ha concluido.");
      logout("revoked");
    }
  }, [accessExpiresAt, advisor?.token]);

  // Guardián unificado de sesión (polling cada 5 min + foco de ventana Web/Tauri con cooldown 60s + AppState)
  useEffect(() => {
    if (!advisor?.token) return;
    if (__DEV__ && isDevModeAdvisor(advisor)) return;

    const runScheduledCheck = () => {
      validateSession({ forceNetwork: true }).catch((e) => console.warn("Fallo al verificar sesión", e));
    };
    const runThrottledCheck = () => {
      validateSession({ forceNetwork: false }).catch((e) => console.warn("Fallo al verificar sesión", e));
    };

    runScheduledCheck();
    const interval = setInterval(runScheduledCheck, 5 * 60 * 1000); // Cada 5 minutos

    const appStateSub = AppState.addEventListener("change", (nextAppState) => {
      if (nextAppState === "active") {
        runThrottledCheck();
      }
    });

    const handleWindowFocus = () => runThrottledCheck();
    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        runThrottledCheck();
      }
    };

    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("focus", handleWindowFocus);
    }
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    return () => {
      clearInterval(interval);
      appStateSub.remove();
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("focus", handleWindowFocus);
      }
      if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [advisor?.token, isOnline]);

  // --- SETTERS ESTÁNDAR (Igual que antes) ---
  const updatePerfil = (f: keyof PerfilData, v: any) =>
    setPerfil((p) => ({ ...p, [f]: v }));
  const addDependiente = () =>
    setPerfil((prev) => ({
      ...prev,
      dependientes: [
        ...prev.dependientes,
        {
          id: Date.now().toString(),
          nombre: "",
          edad: "",
          parentesco: "",
          notas: "",
        },
      ],
    }));
  const updateDependiente = (
    id: string,
    field: keyof Dependiente,
    value: string,
  ) =>
    setPerfil((prev) => ({
      ...prev,
      dependientes: prev.dependientes.map((d) =>
        d.id === id ? { ...d, [field]: value } : d,
      ),
    }));
  const removeDependiente = (id: string) => {
    setPerfil((prev) => ({
      ...prev,
      dependientes: prev.dependientes.filter((d) => d.id !== id),
    }));
    setHijos((prev) => prev.filter((h) => h.id !== id));
  };
  const updateHijoCompleto = (i: number, val: Hijo) =>
    setHijos((prev) => {
      const n = [...prev];
      n[i] = val;
      return n;
    });
  const addHijo = () =>
    setHijos((p) => [
      ...p,
      {
        id: Date.now().toString(),
        nombre: "",
        edad: "",
        universidad: LISTA_UNIVERSIDADES[0],
        yearsFaltantes: 0,
        costoProyectado: 0,
        ahorroAnual: 0,
        incluirAnalisis: true,
      },
    ]);
  const removeHijo = (id: string) =>
    setHijos((p) => p.filter((h) => h.id !== id));
  const updateJubilacion = (f: keyof JubilacionData, v: string) =>
    setJubilacion((p) => ({ ...p, [f]: v }));
  const updateActivo = (f: keyof ActivosData, v: string) =>
    setActivos((p) => ({ ...p, [f]: v }));
  const updatePasivo = (f: keyof PasivosData, v: string) =>
    setPasivos((p) => ({ ...p, [f]: v }));
  const updateSeguro = (t: keyof SegurosData, f: keyof SeguroItem, v: string) =>
    setSeguros((prev) => ({ ...prev, [t]: { ...prev[t], [f]: v } }));
  const updateIngreso = (f: keyof IngresosData, v: string) =>
    setIngresos((p) => ({ ...p, [f]: v }));
  const updateGastoBasico = (f: keyof GastosBasicosData, v: string) =>
    setGastosBasicos((p) => ({ ...p, [f]: v }));
  const updateGastoVariable = (f: keyof GastosVariablesData, v: string) =>
    setGastosVariables((p) => ({ ...p, [f]: v }));
  const updateFallecimiento = (f: keyof FallecimientoData, v: string) =>
    setFallecimiento((p) => ({ ...p, [f]: v }));
  const updateDetalle = (f: keyof DetalleData, v: string) =>
    setDetalle((p) => ({ ...p, [f]: v }));
  const updateCita = (f: keyof CitaData, v: string) =>
    setCita((p) => ({ ...p, [f]: v }));
  const addReferido = () =>
    setReferidos((p) => [
      ...p,
      {
        id: Date.now().toString(),
        nombre: "",
        edad: "",
        ocupacion: "",
        telefono: "",
      },
    ]);
  const removeReferido = (id: string) =>
    setReferidos((p) => p.filter((r) => r.id !== id));
  const updateReferido = (id: string, f: keyof Referido, v: string) =>
    setReferidos((p) => p.map((r) => (r.id === id ? { ...r, [f]: v } : r)));
  const upsertReferido = (refObj: Referido) =>
    setReferidos((prev) => {
      const index = prev.findIndex((r) => r.id === refObj.id);
      return index >= 0
        ? prev.map((r, i) => (i === index ? { ...r, ...refObj } : r))
        : [...prev, refObj];
    });
  const updateNotas = (t: string) => setNotas(t);
  const updatePiramideOrder = (newOrder: any[]) => setPiramideLevels(newOrder);
  const saveVendorName = async (name: string) => {
    setUserName(name);
  }; // Ya no guardamos en local legacy, usamos auth

  // ==========================================
  // 4. LÓGICA CRM + MÉTRICAS
  // ==========================================

  // --- LÓGICA DE GUARDADO (Marca como NO SINCRONIZADO) ---
  const guardarProspecto = async (
    estadoOverride?: "en_espera" | "descartado" | "cierre",
    polizasOverride?: string[],
    acompOverride?: "unaccompanied" | "observation" | "demonstration"
  ) => {
    if (!nombreCliente.trim()) {
      showAlert("Falta registrar un nombre.");
      return;
    }

    const dataSnapshot = {
      perfil,
      hijos,
      jubilacion,
      activos,
      pasivos,
      seguros,
      ingresos,
      gastosBasicos,
      gastosVariables,
      fallecimiento,
      detalle,
      cita,
      referidos,
      notas,
      piramideLevels,
    };
    let nuevaLista = [...listaClientesRef.current];
    const activeClientId = currentClientIdRef.current;
    // Invariante de integridad: un prospecto genuinamente nuevo (sin activeClientId)
    // nunca debe heredar un serverId residual (evita sobrescribir otro perfil en la nube).
    const activeServerId = activeClientId ? currentServerIdRef.current : null;

    // Buscar el prospecto original en local O nube (por ID local o por serverId) para preservar
    // asesorAsignado y fechaCreacion incluso tras un Rescue Mode parcial que lo movió a la nube.
    const prospectoOriginal =
      (activeClientId
        ? listaClientesRef.current.find((c) => c.id === activeClientId) ||
        listaNubeRef.current.find((c) => c.id === activeClientId)
        : null) ||
      (activeServerId
        ? listaClientesRef.current.find((c) => c.serverId === activeServerId) ||
        listaNubeRef.current.find(
          (c) => c.serverId === activeServerId || c.id === activeServerId
        )
        : null);

    // Respaldo adicional en adnAdvisorMapRef por serverId (evita perder advisor_id y crear duplicados
    // si se re-guarda un ADN recién sincronizado antes de que listaNube refresque desde el servidor)
    const effectiveOriginalServerId = prospectoOriginal?.serverId || activeServerId || undefined;
    const fallbackMappedAdvisor = effectiveOriginalServerId
      ? adnAdvisorMapRef.current[effectiveOriginalServerId]
      : undefined;
    const originalAsesorCandidate =
      prospectoOriginal?.asesorAsignado || fallbackMappedAdvisor;

    const resolvedOriginalAsesor = hydrateAsesorAsignado(
      originalAsesorCandidate,
      effectiveOriginalServerId
    );
    // Para ADNs existentes (locales o ya en nube con serverId) priorizar SIEMPRE su asesor original;
    // solo usar asesorSeleccionadoGlobal para ADNs genuinamente nuevos.
    const selectedGlobalAsesor = asesorSeleccionadoGlobalRef.current;
    const isExistingClient = Boolean(prospectoOriginal || activeServerId);
    const asesorFinal = isExistingClient
      ? resolvedOriginalAsesor
      : hydrateAsesorAsignado(selectedGlobalAsesor || undefined);

    const estatusInicial =
      estadoOverride ||
      prospectoOriginal?.estatusAdquisicion ||
      (prospectoOriginal?.estatusCierre ? "cierre" : "en_espera");
    const polizasIniciales =
      polizasOverride ||
      prospectoOriginal?.tiposCierre ||
      (prospectoOriginal?.tipoCierre ? [prospectoOriginal.tipoCierre] : []);

    const activeAdvisor = advisorRef.current || advisor;

    // 1. Crear Objeto Cliente
    const nuevoClienteObj: ClienteGuardado = {
      id: activeClientId || Date.now().toString(),
      serverId: effectiveOriginalServerId,
      nombre: nombreCliente,
      fechaCreacion: prospectoOriginal ? prospectoOriginal.fechaCreacion : new Date().toLocaleDateString("es-MX"),
      estatusAdquisicion: estatusInicial,
      tiposCierre: polizasIniciales,
      accompanimentStatus: acompOverride || (prospectoOriginal ? prospectoOriginal.accompanimentStatus : "unaccompanied"),
      asesorAsignado: asesorFinal,
      sincronizado: activeAdvisor?.training ? true : false, // Los ADNs de práctica nacen 'sincronizados' para que el motor de red los ignore para siempre
      data: dataSnapshot,
    };
    if (estatusInicial === "cierre") nuevoClienteObj.estatusCierre = true;
    if (polizasIniciales.length > 0) nuevoClienteObj.tipoCierre = polizasIniciales[0];

    // 2. Insertar o Actualizar
    if (activeClientId || activeServerId) {
      const index = nuevaLista.findIndex(
        (c) =>
          (activeClientId && c.id === activeClientId) ||
          (activeServerId && c.serverId === activeServerId)
      );
      if (index >= 0) {
        // Mantenemos estatus anterior (legacy o nuevo), reseteamos sincronizado
        nuevoClienteObj.estatusCierre = estadoOverride === "cierre" ? true : nuevaLista[index].estatusCierre;
        nuevoClienteObj.tipoCierre = polizasOverride && polizasOverride.length > 0 ? polizasOverride[0] : nuevaLista[index].tipoCierre;
        nuevoClienteObj.estatusAdquisicion =
          estadoOverride ||
          nuevaLista[index].estatusAdquisicion ||
          (nuevaLista[index].estatusCierre ? "cierre" : "en_espera");
        nuevoClienteObj.tiposCierre =
          polizasOverride ||
          nuevaLista[index].tiposCierre ||
          (nuevaLista[index].tipoCierre ? [nuevaLista[index].tipoCierre] : []);

        // Preservar metadatos vitales para evitar duplicados y pérdida de advisor_id
        nuevoClienteObj.serverId = nuevaLista[index].serverId || effectiveOriginalServerId;
        nuevoClienteObj.fechaCreacion = nuevaLista[index].fechaCreacion;
        nuevoClienteObj.asesorAsignado = hydrateAsesorAsignado(
          nuevaLista[index].asesorAsignado || originalAsesorCandidate,
          nuevoClienteObj.serverId
        );

        nuevaLista[index] = nuevoClienteObj;
      } else {
        nuevaLista.push(nuevoClienteObj);
        updateCurrentClientId(nuevoClienteObj.id);
      }
    } else {
      nuevaLista.push(nuevoClienteObj);
      updateCurrentClientId(nuevoClienteObj.id);
      if (asesorSeleccionadoGlobalRef.current) {
        setAsesorSeleccionadoGlobal(null);
      }
    }

    if (nuevoClienteObj.serverId && nuevoClienteObj.asesorAsignado?.id) {
      rememberAdnAdvisor(nuevoClienteObj.serverId, nuevoClienteObj.asesorAsignado);
    }

    listaClientesRef.current = nuevaLista;
    setListaClientes(nuevaLista);
    await storage.setItem("clientes_db", JSON.stringify(nuevaLista));
    const ownerHash = getAccountStorageHash(activeAdvisor?.email);
    if (ownerHash) {
      await storage.setItem(CLIENTS_DB_OWNER_KEY, ownerHash).catch(() => {});
    }
    if (!activeAdvisor?.training) {
      setSyncStatus("pending"); // Activa alerta visual
    }
    showAlert("Prospecto guardado exitosamente.");

    // Log de auditoría sin volcar datos personales/financieros completos del cliente
    Logger.info(`Prospecto guardado localmente`, {
      id: nuevoClienteObj.id,
      serverId: nuevoClienteObj.serverId || null,
      sincronizado: nuevoClienteObj.sincronizado,
      conAsesorAsignado: Boolean(nuevoClienteObj.asesorAsignado?.id),
    });

    // Disparar sincronización automática pasando el contexto actualizado para evitar carrera
    forceSync(nuevaLista);
  };

  const toggleCierreProspecto = async (
    id: string,
    nuevoEstado: boolean,
    tipoCierre?: string,
  ) => {
    // Función Legacy (dejada por si algo la llamaba externamente antes de este refactor)
    const nuevaLista = listaClientes.map((c) => {
      if (c.id === id) {
        return {
          ...c,
          estatusCierre: nuevoEstado,
          tipoCierre: nuevoEstado ? tipoCierre : undefined,
          estatusAdquisicion: (nuevoEstado ? "cierre" : "en_espera") as
            | "en_espera"
            | "descartado"
            | "cierre",
          tiposCierre: nuevoEstado && tipoCierre ? [tipoCierre] : [],
          sincronizado: advisor?.training ? true : false,
        };
      }
      return c;
    });
    listaClientesRef.current = nuevaLista;
    setListaClientes(nuevaLista);
    await storage.setItem("clientes_db", JSON.stringify(nuevaLista));
  };

  // --- HELPER: Garantiza tener los datos completos antes de re-subir un perfil solo-nube ---
  // Evita sobrescribir/borrar el `data` del servidor cuando el usuario cambia estatus o
  // acompañamiento desde el Tablero sobre un perfil que solo tenía el resumen de GET /api/profiles.
  const hydrateCloudClientFullData = async (cloudMatch: ClienteGuardado): Promise<any | null> => {
    if (cloudMatch.data && cloudMatch.data.perfil) {
      return cloudMatch.data;
    }

    // 1. Intentar descargar el perfil completo desde el servidor
    const activeAdvisor = advisorRef.current || advisor;
    if (cloudMatch.serverId && isOnline && activeAdvisor?.token && !activeAdvisor.training && (!__DEV__ || !isDevModeAdvisor(activeAdvisor))) {
      try {
        const res = await apiFetch(`/api/profiles/${cloudMatch.serverId}`, {
          method: "GET",
          headers: { Authorization: `Bearer ${activeAdvisor.token}` },
        });
        if (res.ok) {
          const fullProfile = await res.json();
          let parsedData: any = {};
          if (typeof fullProfile.data === "string" && fullProfile.data.trim().length > 0) {
            parsedData = JSON.parse(fullProfile.data);
          } else if (typeof fullProfile.data === "object" && fullProfile.data !== null) {
            parsedData = fullProfile.data;
          }
          if (parsedData?.profile && Object.keys(parsedData.profile).length > 0) {
            const unmapped = unmapClientData(parsedData);
            if ((!unmapped.referidos || unmapped.referidos.length === 0) && cloudMatch.data?.referidos?.length > 0) {
              unmapped.referidos = cloudMatch.data.referidos;
            }
            return unmapped;
          }
        }
      } catch (e) {
        Logger.warn(`No se pudo descargar detalle completo antes de actualizar metadatos de ${cloudMatch.nombre}`, e);
      }
    }

    // 2. Fallback: revisar copia completa en archivo muerto local
    if (cloudMatch.serverId) {
      try {
        const rawArchive = await storage.getItem<string>("clientes_archive_db");
        const archiveDB: ClienteGuardado[] = rawArchive ? JSON.parse(rawArchive) : [];
        const match = archiveDB.find((c) => c.serverId === cloudMatch.serverId);
        if (match?.data?.perfil) {
          return match.data;
        }
      } catch {
        // Ignorar error de lectura de archivo muerto
      }
    }

    return null;
  };

  const actualizarEstadoProspecto = async (
    id: string,
    estadoEnums: "en_espera" | "descartado" | "cierre",
    tiposPoliza?: string[],
  ) => {
    const foundInLocal = listaClientes.some((c) => c.id === id);

    if (foundInLocal) {
      // El prospecto existe en local — actualizarlo directamente
      const nuevaLista = listaClientes.map((c) => {
        if (c.id === id) {
          return {
            ...c,
            estatusAdquisicion: estadoEnums,
            tiposCierre: tiposPoliza || [],
            estatusCierre: estadoEnums === "cierre", // Proxy for legacy
            tipoCierre:
              tiposPoliza && tiposPoliza.length > 0 ? tiposPoliza[0] : undefined, // Proxy for legacy
            sincronizado: advisor?.training ? true : false,
          };
        }
        return c;
      });
      listaClientesRef.current = nuevaLista;
      setListaClientes(nuevaLista);
      await storage.setItem("clientes_db", JSON.stringify(nuevaLista));
      forceSync(nuevaLista);
    } else {
      // El prospecto solo existe en la nube (purgado de local).
      // Descargar sus datos completos primero para NO sobrescribir el perfil con campos vacíos.
      const cloudMatch = listaNubeRef.current.find((c) => c.id === id || c.serverId === id);
      if (cloudMatch) {
        const fullData = await hydrateCloudClientFullData(cloudMatch);
        if (!fullData) {
          showAlert("No se pudieron descargar los datos completos del prospecto para actualizar su estatus sin perder información. Verifica tu conexión e intenta de nuevo.");
          return;
        }

        const rematerialized: ClienteGuardado = {
          ...cloudMatch,
          data: fullData,
          asesorAsignado: hydrateAsesorAsignado(cloudMatch.asesorAsignado, cloudMatch.serverId),
          estatusAdquisicion: estadoEnums,
          tiposCierre: tiposPoliza || [],
          estatusCierre: estadoEnums === "cierre",
          tipoCierre:
            tiposPoliza && tiposPoliza.length > 0 ? tiposPoliza[0] : undefined,
          sincronizado: advisor?.training ? true : false, // Marcar para que se re-suba al servidor
        };
        const nuevaLista = [...listaClientesRef.current, rematerialized];
        listaClientesRef.current = nuevaLista;
        setListaClientes(nuevaLista);
        await storage.setItem("clientes_db", JSON.stringify(nuevaLista));

        // También actualizar listaNube para que la UI refleje el cambio inmediatamente
        setListaNube((prev) => {
          const next = prev.map((c) =>
            (c.id === id || c.serverId === id)
              ? { ...c, data: fullData, estatusAdquisicion: estadoEnums, tiposCierre: tiposPoliza || [] }
              : c
          );
          listaNubeRef.current = next;
          return next;
        });
        forceSync(nuevaLista);
      }
    }
  };

  const actualizarAcompanamiento = async (
    id: string,
    status: "unaccompanied" | "observation" | "demonstration"
  ) => {
    const foundInLocal = listaClientesRef.current.some((c) => c.id === id);

    if (foundInLocal) {
      const nuevaLista = listaClientesRef.current.map((c) => {
        if (c.id === id) {
          return {
            ...c,
            accompanimentStatus: status,
            sincronizado: advisor?.training ? true : false,
          };
        }
        return c;
      });
      listaClientesRef.current = nuevaLista;
      setListaClientes(nuevaLista);
      await storage.setItem("clientes_db", JSON.stringify(nuevaLista));
      forceSync(nuevaLista);
    } else {
      // Cloud-only: descargar datos completos primero para evitar pérdida de datos al sincronizar
      const cloudMatch = listaNubeRef.current.find((c) => c.id === id || c.serverId === id);
      if (cloudMatch) {
        const fullData = await hydrateCloudClientFullData(cloudMatch);
        if (!fullData) {
          showAlert("No se pudieron descargar los datos completos del prospecto para actualizar su acompañamiento sin perder información. Verifica tu conexión e intenta de nuevo.");
          return;
        }

        const rematerialized: ClienteGuardado = {
          ...cloudMatch,
          data: fullData,
          asesorAsignado: hydrateAsesorAsignado(cloudMatch.asesorAsignado, cloudMatch.serverId),
          accompanimentStatus: status,
          sincronizado: advisor?.training ? true : false,
        };
        const nuevaLista = [...listaClientesRef.current, rematerialized];
        listaClientesRef.current = nuevaLista;
        setListaClientes(nuevaLista);
        await storage.setItem("clientes_db", JSON.stringify(nuevaLista));

        setListaNube((prev) => {
          const next = prev.map((c) =>
            (c.id === id || c.serverId === id)
              ? { ...c, data: fullData, accompanimentStatus: status }
              : c
          );
          listaNubeRef.current = next;
          return next;
        });
        forceSync(nuevaLista);
      }
    }
  };

  const actualizarAsesorProspecto = async (
    id: string,
    nuevoAsesor: { id: string; nombre: string } | null
  ) => {
    const target = listaClientesRef.current.find((c) => c.id === id);
    if (!target || target.sincronizado || target.serverId) {
      return;
    }

    const nuevaLista = listaClientesRef.current.map((c) => {
      if (c.id === id) {
        return {
          ...c,
          asesorAsignado: nuevoAsesor ? { id: nuevoAsesor.id, nombre: nuevoAsesor.nombre } : undefined,
          sincronizado: advisorRef.current?.training ? true : false,
        };
      }
      return c;
    });

    listaClientesRef.current = nuevaLista;
    setListaClientes(nuevaLista);
    await storage.setItem("clientes_db", JSON.stringify(nuevaLista));
    setSyncStatus("pending");

    Logger.info(`Asesor asignado actualizado en prospecto local`, {
      id,
      nombre: target.nombre,
      asesorAnterior: target.asesorAsignado || null,
      asesorNuevo: nuevoAsesor || null,
    });

    await forceSync(nuevaLista);
  };

  const cargarProspecto = async (cliente: ClienteGuardado) => {
    let d = cliente.data;
    const activeAdvisor = advisorRef.current || advisor;

    // API v10+ — LAZY LOADING: Si es un perfil de la nube (sincronizado + serverId)
    // y no tiene datos cargados aún, obtenerlos bajo demanda (nunca para Advisor_Trainee ni Training en v16–v17).
    const hasData = d && Object.keys(d).length > 0 && d.perfil;

    if (!hasData && cliente.serverId && !activeAdvisor?.training) {
      // --- GUARDIA OFFLINE: Si no hay conexión o token, NO cargamos datos vacíos ---
      if (!isOnline || !activeAdvisor?.token) {
        showAlert("Sin conexión a internet. No se pueden obtener los datos completos de este prospecto. Conéctate a internet e intenta de nuevo.");
        return; // Abortar — no modificamos ningún estado del formulario
      }

      setIsFetchingCloud(true);
      let fetchSucceeded = false;
      try {
        const res = await apiFetch(`/api/profiles/${cliente.serverId}`, {
          method: "GET",
          headers: { Authorization: `Bearer ${activeAdvisor.token}` },
        });

        if (res.ok) {
          const fullProfile = await res.json();
          let parsedData: any = {};
          try {
            if (typeof fullProfile.data === 'string' && fullProfile.data.trim().length > 0) {
              parsedData = JSON.parse(fullProfile.data);
            } else if (typeof fullProfile.data === 'object' && fullProfile.data !== null) {
              parsedData = fullProfile.data;
            }
          } catch (e) {
            console.error("Error parsing profile data from server:", e);
            parsedData = {};
          }

          const hasRealData = parsedData.profile && Object.keys(parsedData.profile).length > 0;

          if (fullProfile.needs_resync === true || !hasRealData) {
            // API v16: el servidor no pudo devolver el detalle (needs_resync: true o data vacía).
            // Antes de mostrar vacío, intentar rescatar copia local desde archivo muerto y re-subirla.
            try {
              const rawArchive = await storage.getItem<string>("clientes_archive_db");
              const archiveDB: ClienteGuardado[] = rawArchive ? JSON.parse(rawArchive) : [];
              const archiveIdx = archiveDB.findIndex((c) => c.serverId === cliente.serverId);

              if (archiveIdx !== -1 && archiveDB[archiveIdx].data?.perfil) {
                const rescued = { ...archiveDB[archiveIdx], sincronizado: false };
                archiveDB.splice(archiveIdx, 1);
                await storage.setItem("clientes_archive_db", JSON.stringify(archiveDB));

                setListaClientes((prev) => {
                  const alreadyInLocal = prev.some((c) => c.serverId === rescued.serverId);
                  const nextList = alreadyInLocal ? prev : [...prev, rescued];
                  listaClientesRef.current = nextList;
                  storage.setItem("clientes_db", JSON.stringify(nextList)).catch(console.error);
                  return nextList;
                });

                d = rescued.data;
                fetchSucceeded = true;
                Logger.info(`[needs_resync] Copia local rescatada de archivo muerto al abrir ${cliente.nombre}`);
                setTimeout(() => {
                  forceSync(undefined, true);
                }, 1500);
              }
            } catch (archErr) {
              console.warn("Error consultando archivo muerto en cargarProspecto:", archErr);
            }

            if (!fetchSucceeded) {
              console.warn("[cargarProspecto] Servidor devolvió 200 pero sin datos completos para:", cliente.serverId);
              showAlert("Los datos completos de este prospecto no están disponibles en el servidor.");
              setAsesorSeleccionadoGlobal(null);
              updateCurrentClientId(cliente.id);
              updateCurrentServerId(cliente.serverId || null);
              setNombreCliente(cliente.nombre);
              const resumenReferidos = cliente.data?.referidos || [];
              setReferidos(resumenReferidos);
              setPerfil(initialPerfil);
              setHijos([]);
              setJubilacion(initialJubilacion);
              setActivos(initialActivos);
              setPasivos(initialPasivos);
              setSeguros(initialSeguros);
              setIngresos(initialIngresos);
              setGastosBasicos(initialGastosBasicos);
              setGastosVariables(initialGastosVariables);
              setFallecimiento(initialFallecimiento);
              setDetalle(initialDetalle);
              setCita(initialCita);
              setNotas("");
              setPiramideLevels([...INITIAL_PIRAMIDE_LEVELS]);
              return;
            }
          } else {
            d = unmapClientData(parsedData);
            fetchSucceeded = true;
          }

          // Preservar referidos: si el servidor no devolvió referidos pero el resumen sí los tiene
          if ((!d.referidos || d.referidos.length === 0) && cliente.data?.referidos?.length > 0) {
            d.referidos = cliente.data.referidos;
          }

          // Actualizar listaNube con los datos descargados para no volver a pedirlos
          setListaNube((prev) => {
            const next = prev.map((c) => c.serverId === cliente.serverId ? {
              ...c,
              data: d,
              accompanimentStatus: fullProfile.accompaniment_status || c.accompanimentStatus || "unaccompanied"
            } : c);
            listaNubeRef.current = next;
            return next;
          });
        } else if (res.status === 429) {
          showAlert("El servidor está ocupado (límite de peticiones). Intenta abrir el prospecto nuevamente en unos segundos.");
          return;
        } else if (res.status === 401 || res.status === 403) {
          Logger.warn(`GET /api/profiles/{id} rechazado por sesión inválida`, { status: res.status });
          await logout("revoked");
          return;
        } else if (res.status === 404) {
          // En API v16+, 404 puede indicar perfil inexistente O sesión revocada: desambiguar
          const stillValid = await validateSession();
          if (!stillValid) return;
          showAlert("No se pudo obtener el perfil del servidor (404).");
          return;
        } else {
          showAlert(`Error al obtener el perfil (${res.status}). Intenta de nuevo.`);
          return;
        }
      } catch (e: any) {
        console.error("Error al cargar detalle del perfil:", e);
        showAlert("Error de red al obtener los datos del prospecto. Verifica tu conexión a internet.");
        return;
      } finally {
        setIsFetchingCloud(false);
      }

      if (!fetchSucceeded) return;
    }

    // Limpiar selección global de asesor al abrir un prospecto existente para no sobreescribir su advisor_id
    setAsesorSeleccionadoGlobal(null);
    if (cliente.serverId && cliente.asesorAsignado?.id) {
      rememberAdnAdvisor(cliente.serverId, cliente.asesorAsignado);
    }

    // Solo modificamos el estado del formulario si tenemos datos reales
    updateCurrentClientId(cliente.id);
    updateCurrentServerId(cliente.serverId || null);
    setNombreCliente(cliente.nombre);
    setPerfil(d.perfil ? { ...initialPerfil, ...d.perfil, dependientes: Array.isArray(d.perfil.dependientes) ? d.perfil.dependientes : [] } : initialPerfil);
    setHijos(d.hijos || []);
    setJubilacion(d.jubilacion || initialJubilacion);
    setActivos(d.activos || initialActivos);
    setPasivos(d.pasivos || initialPasivos);
    setSeguros(d.seguros || initialSeguros);
    setIngresos(d.ingresos || initialIngresos);
    setGastosBasicos(d.gastosBasicos || initialGastosBasicos);
    setGastosVariables(d.gastosVariables || initialGastosVariables);
    setFallecimiento(d.fallecimiento || initialFallecimiento);
    setDetalle(d.detalle || initialDetalle);
    setCita(d.cita || initialCita);
    setReferidos(d.referidos || []);
    setNotas(d.notas || "");
    const validPiramide = Array.isArray(d.piramideLevels)
      ? d.piramideLevels.filter((l: any) => l && l.id && l.label)
      : [];
    setPiramideLevels(
      validPiramide.length > 0
        ? validPiramide
        : [...INITIAL_PIRAMIDE_LEVELS]
    );
    showAlert(`Cargado: ${cliente.nombre}`);
  };

  const borrarCliente = async (id: string) => {
    // --- PASO 1: Resolver el serverId antes de modificar el estado ---
    // Buscamos primero en la lista local; si no está ahí, buscamos en listaNube
    // (un prospecto "solo nube" usa su serverId como id en el tablero).
    const clienteLocal = listaClientesRef.current.find((c) => c.id === id);
    const clienteNube = !clienteLocal ? listaNubeRef.current.find((c) => c.id === id || c.serverId === id) : null;
    const serverIdToDelete = clienteLocal?.serverId || clienteNube?.serverId || null;
    const nombreEliminado = clienteLocal?.nombre || clienteNube?.nombre || "";

    Logger.info(`Usuario eliminó prospecto`, {
      id,
      serverId: serverIdToDelete,
      nombre: nombreEliminado,
      eraLocal: Boolean(clienteLocal),
      eraPendiente: Boolean(clienteLocal && !clienteLocal.sincronizado),
      asesorAsignado: clienteLocal?.asesorAsignado || clienteNube?.asesorAsignado || null,
    });

    // --- PASO 2: Borrado local inmediato (UX sin esperar al servidor) ---
    if (clienteLocal) {
      const nuevaLista = listaClientesRef.current.filter((c) => c.id !== id);
      listaClientesRef.current = nuevaLista;
      setListaClientes(nuevaLista);
      await storage.setItem("clientes_db", JSON.stringify(nuevaLista));
    }
    if (
      currentClientIdRef.current === id ||
      (Boolean(serverIdToDelete) && currentServerIdRef.current === serverIdToDelete)
    ) {
      nuevoAnalisis(true); // No mostrar "listo para nuevo prospecto"
    }

    // --- PASO 3: Notificar al servidor si el prospecto tiene serverId
    //     y el usuario tiene sesión activa y no está en modo capacitación ---
    const activeAdvisor = advisorRef.current || advisor;
    if (serverIdToDelete && activeAdvisor?.token && !activeAdvisor.training) {
      try {
        const res = await apiFetch(`/api/profiles/${serverIdToDelete}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${activeAdvisor.token}` },
        });

        if (res.ok || res.status === 404) {
          // 200 = eliminado en servidor. 404 = ya no existía. Ambos son éxito.
          setListaNube((prev) => {
            const next = prev.filter((c) => c.serverId !== serverIdToDelete);
            listaNubeRef.current = next;
            return next;
          });
          setTimeout(() => showAlert("Prospecto eliminado exitosamente."), 100);
        } else if (res.status === 401 || res.status === 403) {
          // Token inválido o expirado — forzar logout por revocación
          Logger.warn(`Eliminación rechazada por el servidor (Sesión inválida)`, {
            status: res.status,
            serverId: serverIdToDelete,
          });
          await logout("revoked");
        } else if (res.status === 429) {
          Logger.warn(`Eliminación limitada por 429`, { serverId: serverIdToDelete });
          setTimeout(() => showAlert("Prospecto eliminado localmente. El servidor estuvo ocupado (429); intenta refrescar tus ADNs."), 100);
        } else {
          Logger.warn(`Eliminación en servidor devolvió status inesperado`, {
            status: res.status,
            serverId: serverIdToDelete,
          });
          setTimeout(() => showAlert("Prospecto eliminado localmente. No se pudo confirmar la eliminación en el servidor, intenta sincronizar."), 100);
        }
      } catch (e) {
        Logger.warn(`Error de red al eliminar prospecto en servidor`, { serverId: serverIdToDelete, error: e });
        setTimeout(() => showAlert("Prospecto eliminado de tu dispositivo. Sin conexión: el servidor será notificado cuando recuperes internet."), 100);
      }
    } else {
      // Sin serverId (nunca sincronizado) o modo training: solo borrado local
      setTimeout(() => showAlert("Prospecto eliminado exitosamente."), 100);
    }
  };

  const nuevoAnalisis = (
    silencioso = false,
    options?: NuevoAnalisisOptions
  ) => {
    // Si reseteamos para un nuevo perfil, eliminamos el draft temporal
    storage.removeItem("draft_prospect_v1").catch(console.error);
    resetWorkingFormState(options);
    if (!silencioso) {
      const targetAsesor = asesorSeleccionadoGlobalRef.current;
      showAlert(
        targetAsesor?.nombre
          ? `Listo para nuevo prospecto para ${targetAsesor.nombre}.`
          : "Listo para nuevo prospecto."
      );
      // Auto-sync solo si no fue un reseteo programático (que probablemente ya lanzó su propio sync)
      forceSync();
    }
  };

  // API Desktop v20: Envío de reporte técnico a POST /api/app-reports.
  // Disponible para los 5 roles (SuperAdmin, TeamLeader, Advisor, Advisor_Trainee y Training).
  const sendAppReport = async (comment?: string): Promise<AppReportResult> => {
    const activeAdvisor = advisorRef.current || advisor;
    if (!activeAdvisor?.token) {
      return {
        ok: false,
        code: "session_expired",
        userMessage: "No hay una sesión activa. Inicia sesión nuevamente.",
      };
    }

    if (activeAdvisor.canSendReports === false) {
      return {
        ok: false,
        code: "role_not_allowed",
        userMessage: "Tu cuenta no tiene permisos para enviar reportes técnicos.",
      };
    }

    if (isSendingReportRef.current) {
      return {
        ok: false,
        code: "in_progress",
        userMessage:
          "Ya se está enviando un reporte en este momento. Espera a que termine antes de enviar otro.",
      };
    }

    if (__DEV__ && isDevModeAdvisor(activeAdvisor)) {
      Logger.info("Envío de reporte simulado en DEV-MODE");
      return {
        ok: true,
        status: 201,
        userMessage: "Modo DEV: reporte técnico simulado correctamente (no enviado al servidor).",
      };
    }

    if (!isOnline) {
      return {
        ok: false,
        code: "offline",
        userMessage: "Necesitas conexión a internet para enviar un reporte técnico.",
      };
    }

    isSendingReportRef.current = true;
    setIsSendingReport(true);

    try {
      const [rawLogs, deviceMeta] = await Promise.all([
        Logger.getLogsFormatted().catch(() => ""),
        getAppReportDeviceMetadata(),
      ]);

      const pendingClientsCount = listaClientesRef.current.filter(
        (c) => !c.sincronizado
      ).length;

      const built = buildAppReportPayload({
        appVersion: deviceMeta.app_version,
        os: deviceMeta.os,
        comment,
        rawLogs,
        diagnosticContext: {
          isOnline,
          syncStatus,
          pendingClientsCount,
          training: Boolean(activeAdvisor.training),
          isLeader: Boolean(activeAdvisor.isLider),
          isAdmin: Boolean(activeAdvisor.isAdmin),
        },
      });

      const result = await sendAppReportRequest(activeAdvisor.token, built.bodyString);

      // En API v20, 404 en /api/app-reports significa token inválido O rol no autorizado.
      // Desambiguamos directamente contra GET /api/me/access-status para distinguir:
      // - 404/401/403 -> sesión definitivamente expirada/revocada (cerrar sesión)
      // - 200 -> sesión definitivamente válida, por lo tanto el rol no tiene permiso (ocultar acción sin logout)
      // - 429/5xx/error de red -> inconcluso (no cerrar sesión NI ocultar permanentemente la acción)
      if (!result.ok && result.code === "auth_or_role_denied") {
        let accessStatusCode: number | null = null;
        try {
          const checkRes = await apiFetch(
            "/api/me/access-status",
            {
              method: "GET",
              headers: { Authorization: `Bearer ${activeAdvisor.token}` },
            },
            { maxRetries: 1 }
          );
          accessStatusCode = checkRes.status;
        } catch {
          accessStatusCode = null;
        }

        if (accessStatusCode === 404 || accessStatusCode === 401 || accessStatusCode === 403) {
          Logger.warn("POST /api/app-reports devolvió 404 y /api/me/access-status confirmó sesión revocada", {
            accessStatusCode,
          });
          if (advisorRef.current?.token === activeAdvisor.token) {
            Alert.alert(
              "Error de Autenticación",
              `El servidor denegó tu sesión (Código: ${accessStatusCode}). Saliendo...`
            );
            await logout("revoked");
          }
          return {
            ok: false,
            code: "session_expired",
            status: result.status,
            userMessage: "Tu sesión ha expirado o fue revocada. Inicia sesión nuevamente.",
          };
        }

        if (accessStatusCode === 200) {
          // Sesión definitivamente vigente: el 404 provino del permiso de rol en /api/app-reports
          // (los 5 roles permitidos son los mismos que en GET /api/app-update en API v20)
          clearUpdaterSessionWithTauri().catch(() => {});
          if (advisorRef.current?.token === activeAdvisor.token) {
            const updatedUser: Advisor = { ...activeAdvisor, canSendReports: false };
            advisorRef.current = updatedUser;
            setAdvisor(updatedUser);
            try {
              const now = Date.now();
              await persistSessionSnapshot(
                updatedUser,
                sessionLoginTimeRef.current || now,
                Math.max(now, sessionLastSeenAtRef.current || now),
                accessExpiresAtRef.current
              );
            } catch {
              // Ignorar error puramente de persistencia
            }
          }

          Logger.warn("POST /api/app-reports devolvió 404 con sesión válida (200 en access-status; rol no autorizado)");
          return {
            ok: false,
            code: "role_not_allowed",
            status: result.status,
            userMessage: "Tu cuenta no tiene permisos para enviar reportes técnicos.",
          };
        }

        // Fallo transitorio (429/5xx/red) al desambiguar: no cerrar sesión ni bloquear la UI
        Logger.warn("No se pudo desambiguar 404 de /api/app-reports por fallo transitorio en access-status", {
          accessStatusCode,
        });
        return {
          ok: false,
          code: accessStatusCode === 429 ? "rate_limited" : "network_error",
          status: accessStatusCode ?? result.status,
          userMessage:
            "No se pudo verificar el estado de tu sesión tras el rechazo del servidor. Intenta de nuevo en unos momentos.",
        };
      }

      if (result.ok) {
        Logger.info("Reporte técnico enviado correctamente a POST /api/app-reports", {
          logBytes: built.logBytes,
          bodyBytes: built.bodyBytes,
          wasTruncated: built.wasTruncated,
        });
      } else {
        Logger.warn("Error al enviar reporte técnico a POST /api/app-reports", {
          code: result.code,
          status: result.status,
        });
      }

      return result;
    } finally {
      isSendingReportRef.current = false;
      setIsSendingReport(false);
    }
  };

  return (
    <FinancialContext.Provider
      value={{
        isInitialized,
        advisor,
        login,
        logout,
        validateSession,
        isAuthenticated: !!advisor,
        bypassLoginForDev,
        accessExpiresAt,
        canSendReports: Boolean(advisor && advisor.canSendReports !== false),
        isSendingReport,
        sendAppReport,
        userName,
        setUserName: saveVendorName,
        nombreCliente,
        setNombreCliente,
        perfil,
        updatePerfil,
        hijos,
        updateHijoCompleto,
        addHijo,
        removeHijo,
        jubilacion,
        updateJubilacion,
        activos,
        updateActivo,
        pasivos,
        updatePasivo,
        seguros,
        updateSeguro,
        ingresos,
        updateIngreso,
        gastosBasicos,
        updateGastoBasico,
        gastosVariables,
        updateGastoVariable,
        fallecimiento,
        updateFallecimiento,
        detalle,
        updateDetalle,
        cita,
        updateCita,
        referidos,
        addReferido,
        updateReferido,
        removeReferido,
        upsertReferido,
        notas,
        updateNotas,
        piramideLevels,
        updatePiramideOrder,
        guardarProspecto,
        cargarProspecto,
        listaClientes,
        currentClientId,
        currentServerId,
        listaNube,
        isFetchingCloud,
        fetchSincronizadosNube,
        borrarCliente,
        nuevoAnalisis,
        toggleCierreProspecto,
        actualizarEstadoProspecto, // <--- Nueva función expuesta
        actualizarAcompanamiento,
        actualizarAsesorProspecto,

        // Líder de Equipo / SuperAdmin
        isLider,
        isAdmin: advisor?.isAdmin === true,
        equipoLider,
        verificarLider,
        asesorSeleccionadoGlobal,
        setAsesorSeleccionadoGlobal,

        addDependiente,
        updateDependiente,
        removeDependiente,
        // Sync
        syncStatus,
        lastSyncTime,
        isOnline,
        toggleOnlineSimulation,
        forceSync,
        showAlert,
      }}
    >
      {children}

      {/* GLOBAL INFO MODAL NATIVO */}
      <Modal visible={alertVisible} animationType="fade" transparent>
        <View style={ctxStyles.modalOverlay}>
          <View style={ctxStyles.modalContent}>
            <View style={ctxStyles.iconContainer}>
              <Text style={ctxStyles.iconText}>ℹ️</Text>
            </View>
            <Text style={ctxStyles.modalTitle}>Información</Text>
            <Text style={ctxStyles.modalMessage}>{alertMessage}</Text>

            <TouchableOpacity
              style={ctxStyles.button}
              onPress={() => setAlertVisible(false)}>
              <Text style={ctxStyles.buttonText}>Aceptar</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </FinancialContext.Provider>
  );
};

const ctxStyles = StyleSheet.create({
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 999999,
    elevation: 100,
  },
  modalContent: {
    width: '90%',
    maxWidth: 400,
    backgroundColor: '#fff',
    borderRadius: 16,
    padding: 30,
    alignItems: 'center',
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.25,
    shadowRadius: 10,
    elevation: 100,
    zIndex: 999999,
  },
  iconContainer: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: '#e0f2fe',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 20,
  },
  iconText: {
    fontSize: 26,
    color: '#0e8ece',
  },
  modalTitle: {
    fontSize: 20,
    fontWeight: 'bold',
    color: '#161616',
    marginBottom: 12,
    textAlign: 'center',
  },
  modalMessage: {
    fontSize: 15,
    color: '#6b7280',
    textAlign: 'center',
    marginBottom: 30,
    lineHeight: 22,
  },
  button: {
    width: '100%',
    paddingVertical: 14,
    borderRadius: 12,
    backgroundColor: '#2665ad',
    alignItems: 'center',
    shadowColor: '#2665ad',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 4,
  },
  buttonText: {
    color: '#fff',
    fontSize: 15,
    fontWeight: 'bold',
  }
});

export const useFinancialData = () => {
  const context = useContext(FinancialContext);
  if (!context)
    throw new Error(
      "useFinancialData debe usarse dentro de un FinancialProvider",
    );
  return context;
};
