/**
 * Fuente única de verdad de versión y notas de lanzamiento de VigADN.
 *
 * En cada nuevo release, actualiza únicamente este archivo:
 * - `APP_VERSION` se refleja automáticamente en Configuración, `POST /api/login?api=true`,
 *   `POST /api/app-reports` y el puente de sesión del actualizador (`GET /api/app-update`, API Desktop v20).
 * - `APP_RELEASE_NOTES` alimenta el modal de "Notas de versión" en Configuración.
 */
export const APP_VERSION = "1.3.17";

export const APP_RELEASE_NOTES_URL = "https://panel.vigvita.com.mx/vigadn/release-notes";

export const PRIVACY_POLICY_URL = "https://panel.vigvita.com.mx/privacy-policy";
export const TERMS_AND_CONDITIONS_URL = "https://panel.vigvita.com.mx/terms-and-conditions";
export const LEGAL_CONSENT_VERSION = "2026-12-v1";

export interface ReleaseNoteItem {
    /** Título en negritas opcional al inicio de la viñeta (ej. "Soporte Técnico"). */
    title?: string;
    /** Descripción del cambio. */
    description: string;
}

export interface ReleaseNoteSection {
    /** Encabezado de la sección (se muestra como "<sectionTitle> (v<APP_VERSION>):"). */
    sectionTitle: string;
    items: ReleaseNoteItem[];
}

export const APP_RELEASE_NOTES: ReleaseNoteSection[] = [
    {
        sectionTitle: "Generales",
        items: [
            {
                title: "Envío directo de reportes y registros (Logs)",
                description:
                    "Ahora puedes enviar reportes técnicos con los registros de diagnóstico directamente al administrador del sistema desde Configuración, con la opción de agregar un comentario sobre el problema.",
            },
            {
                title: "Correcciones y mejoras menores",
                description:
                    "Mejoras generales en la aplicación y optimizaciones de estabilidad.",
            },
        ],
    },
];
