import React, { useState, useEffect, useRef } from 'react';
import { CustomScrollView } from '../../components/CustomScrollView';
import { View, Text, StyleSheet, TouchableOpacity, Modal, Linking, Platform, SafeAreaView, Animated, TextInput, ActivityIndicator, KeyboardAvoidingView } from 'react-native';
import { FontAwesome } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useFinancialData } from '../../context/FinancialContext';
import {
    APP_VERSION,
    APP_RELEASE_NOTES,
    APP_RELEASE_NOTES_URL,
    PRIVACY_POLICY_URL,
    TERMS_AND_CONDITIONS_URL,
} from '../../constants/AppInfo';
import { openExternalUrl } from '../../utils/legalConsent';
import { APP_REPORT_MAX_COMMENT_CHARS } from '../../utils/apiClient';

// --- COLORES (Consistentes con Tablero) ---
const COLORS = {
    azul1: '#2665ad',
    azul2: '#0e8ece',
    verde: '#8cbe27',
    negro: '#161616',
    grisFondo: '#F9FAFB',
    grisInput: '#F3F4F6',
    blanco: '#FFFFFF',
    textoGris: '#6b7280',
};

export default function ConfiguracionScreen() {
    const router = useRouter();
    const {
        advisor,
        listaClientes,
        forceSync,
        logout,
        showAlert,
        isOnline,
        canSendReports,
        isSendingReport,
        sendAppReport,
    } = useFinancialData();
    const [modalNotasVisible, setModalNotasVisible] = useState(false);
    const [modalLogoutVisible, setModalLogoutVisible] = useState(false);
    const [isSyncingBeforeLogout, setIsSyncingBeforeLogout] = useState(false);

    const pendingUnsyncedCount = !advisor?.training && Array.isArray(listaClientes)
        ? listaClientes.filter((c) => !c.sincronizado).length
        : 0;

    // --- ESTADOS ENVÍO DE REPORTE (API Desktop v19: POST /api/app-reports) ---
    const [modalReportVisible, setModalReportVisible] = useState(false);
    const [reportComment, setReportComment] = useState("");
    const [reportError, setReportError] = useState<string | null>(null);
    const commentCharCount = Array.from(reportComment).length;

    const handleLogout = () => {
        setModalLogoutVisible(true);
    };

    const confirmLogout = async () => {
        if (isSyncingBeforeLogout) return;
        setModalLogoutVisible(false);
        setReportComment("");
        setReportError(null);
        await logout("manual");
        router.replace('/');
    };

    const confirmSyncAndLogout = async () => {
        if (isSyncingBeforeLogout) return;
        setIsSyncingBeforeLogout(true);
        let syncResult = "";
        try {
            if (typeof forceSync === 'function') {
                syncResult = await forceSync(undefined, true);
            }
        } finally {
            setIsSyncingBeforeLogout(false);
        }
        setModalLogoutVisible(false);
        setReportComment("");
        setReportError(null);
        // Si forceSync ya cerró sesión por revocación (401/404), evitar doble logout
        if (!syncResult.startsWith("ERROR: Sesión Inválida")) {
            await logout("manual");
        }
        router.replace('/');
    };

    // --- ANIMACIONES ---
    const fadeAnim = useRef(new Animated.Value(0)).current;
    const slideAnim = useRef(new Animated.Value(50)).current;

    useEffect(() => {
        Animated.parallel([
            Animated.timing(fadeAnim, {
                toValue: 1,
                duration: 800,
                useNativeDriver: Platform.OS !== 'web',
            }),
            Animated.spring(slideAnim, {
                toValue: 0,
                friction: 6,
                useNativeDriver: Platform.OS !== 'web',
            }),
        ]).start();
    }, []);

    const handleOpenReportModal = () => {
        setReportError(null);
        setModalReportVisible(true);
    };

    const handleCloseReportModal = () => {
        if (isSendingReport) return;
        setModalReportVisible(false);
        setReportError(null);
    };

    const handleSendReport = async () => {
        if (isSendingReport) return;
        setReportError(null);

        const result = await sendAppReport(reportComment);
        if (result.ok) {
            setReportComment("");
            setReportError(null);
            setModalReportVisible(false);
            showAlert(result.userMessage);
            return;
        }

        if (result.code === "session_expired") {
            setModalReportVisible(false);
            router.replace('/');
            return;
        }

        if (result.code === "role_not_allowed") {
            setModalReportVisible(false);
            showAlert(result.userMessage);
            return;
        }

        // Conservar el comentario escrito para que el usuario pueda reintentar sin perderlo
        setReportError(result.userMessage);
    };

    return (
        <SafeAreaView style={styles.safeArea}>
            <View style={styles.mainContainer}>
                {/* --- FONDO ATMOSFÉRICO --- */}
                <View style={styles.backgroundBlobContainer}>
                    <View style={[styles.blob, { backgroundColor: COLORS.azul1, top: -50, left: -50 }]} />
                    <View style={[styles.blob, { backgroundColor: COLORS.verde, top: '40%', right: -150 }]} />
                    <View style={[styles.blob, { backgroundColor: COLORS.azul2, bottom: -100, left: '10%' }]} />
                </View>

                <CustomScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>

                    {/* --- HEADER --- */}
                    <Animated.View style={{ opacity: fadeAnim, transform: [{ translateY: slideAnim }] }}>
                        <View style={styles.header}>
                            <TouchableOpacity onPress={() => router.push('/(tabs)/8-tablero-demo')} style={styles.iconHeader}>
                                <FontAwesome name="arrow-left" size={24} color={COLORS.blanco} />
                            </TouchableOpacity>
                            <View>
                                <Text style={styles.subtitle}>AJUSTES DEL SISTEMA</Text>
                                <Text style={styles.title}>Configuración</Text>
                            </View>
                        </View>
                    </Animated.View>

                    {/* --- OPCIONES DE CONFIGURACIÓN --- */}
                    <Animated.View style={[styles.card, { opacity: fadeAnim, transform: [{ translateY: slideAnim }] }]}>
                        <View style={styles.cardHeaderRow}>
                            <View style={[styles.iconBox, { backgroundColor: '#dbeafe' }]}>
                                <FontAwesome name="cogs" size={16} color={COLORS.azul1} />
                            </View>
                            <Text style={styles.cardTitle}>General</Text>
                        </View>

                        <TouchableOpacity
                            style={styles.optionItem}
                            onPress={() => setModalNotasVisible(true)}
                            activeOpacity={0.7}
                        >
                            <View style={styles.optionIconContainer}>
                                <FontAwesome name="info-circle" size={20} color={COLORS.azul1} />
                            </View>
                            <View style={styles.optionTextContainer}>
                                <Text style={styles.optionTitle}>Notas de versión</Text>
                                <Text style={styles.optionDesc}>Descubre las novedades de VigADN v{APP_VERSION}</Text>
                            </View>
                            <FontAwesome name="chevron-right" size={14} color={COLORS.textoGris} />
                        </TouchableOpacity>
                    </Animated.View>

                    {canSendReports && (
                        <Animated.View style={[styles.card, { opacity: fadeAnim, transform: [{ translateY: slideAnim }] }]}>
                            <View style={styles.cardHeaderRow}>
                                <View style={[styles.iconBox, { backgroundColor: '#dcfce7' }]}>
                                    <FontAwesome name="support" size={16} color={COLORS.verde} />
                                </View>
                                <Text style={styles.cardTitle}>Soporte Técnico</Text>
                            </View>

                            <TouchableOpacity
                                style={styles.optionItem}
                                onPress={handleOpenReportModal}
                                activeOpacity={0.7}
                            >
                                <View style={styles.optionIconContainer}>
                                    <FontAwesome name="paper-plane" size={18} color={COLORS.verde} />
                                </View>
                                <View style={styles.optionTextContainer}>
                                    <Text style={styles.optionTitle}>Enviar reporte de soporte</Text>
                                    <Text style={styles.optionDesc}>Envía los registros de diagnóstico al administrador del sistema</Text>
                                </View>
                                <FontAwesome name="chevron-right" size={14} color={COLORS.textoGris} />
                            </TouchableOpacity>
                        </Animated.View>
                    )}

                    <Animated.View style={[styles.card, { opacity: fadeAnim, transform: [{ translateY: slideAnim }] }]}>
                        <View style={styles.cardHeaderRow}>
                            <View style={[styles.iconBox, { backgroundColor: '#e0f2fe' }]}>
                                <FontAwesome name="balance-scale" size={16} color={COLORS.azul1} />
                            </View>
                            <Text style={styles.cardTitle}>Legal</Text>
                        </View>

                        <TouchableOpacity
                            style={styles.optionItem}
                            onPress={() => openExternalUrl(PRIVACY_POLICY_URL)}
                            activeOpacity={0.7}
                            accessibilityRole="link"
                        >
                            <View style={styles.optionIconContainer}>
                                <FontAwesome name="lock" size={20} color={COLORS.azul1} />
                            </View>
                            <View style={styles.optionTextContainer}>
                                <Text style={styles.optionTitle}>Aviso de Privacidad</Text>
                                <Text style={styles.optionDesc}>Consulta nuestro aviso de privacidad en el navegador</Text>
                            </View>
                            <FontAwesome name="external-link" size={14} color={COLORS.textoGris} />
                        </TouchableOpacity>

                        <TouchableOpacity
                            style={[styles.optionItem, { marginTop: 12 }]}
                            onPress={() => openExternalUrl(TERMS_AND_CONDITIONS_URL)}
                            activeOpacity={0.7}
                            accessibilityRole="link"
                        >
                            <View style={styles.optionIconContainer}>
                                <FontAwesome name="file-text-o" size={18} color={COLORS.azul1} />
                            </View>
                            <View style={styles.optionTextContainer}>
                                <Text style={styles.optionTitle}>Términos y Condiciones</Text>
                                <Text style={styles.optionDesc}>Consulta los términos y condiciones de uso en el navegador</Text>
                            </View>
                            <FontAwesome name="external-link" size={14} color={COLORS.textoGris} />
                        </TouchableOpacity>
                    </Animated.View>

                    <Animated.View style={[styles.card, { opacity: fadeAnim, transform: [{ translateY: slideAnim }] }]}>
                        <View style={styles.cardHeaderRow}>
                            <View style={[styles.iconBox, { backgroundColor: '#fee2e2' }]}>
                                <FontAwesome name="shield" size={16} color="#ef4444" />
                            </View>
                            <Text style={styles.cardTitle}>Cuenta</Text>
                        </View>

                        <TouchableOpacity
                            style={[styles.optionItem, { borderColor: '#fee2e2' }]}
                            onPress={handleLogout}
                            activeOpacity={0.7}
                        >
                            <View style={[styles.optionIconContainer, { backgroundColor: '#fee2e2' }]}>
                                <FontAwesome name="sign-out" size={20} color="#ef4444" />
                            </View>
                            <View style={styles.optionTextContainer}>
                                <Text style={[styles.optionTitle, { color: '#ef4444' }]}>Cerrar Sesión</Text>
                                <Text style={styles.optionDesc}>Salir de la cuenta de forma segura</Text>
                            </View>
                            <FontAwesome name="chevron-right" size={14} color="#ef4444" opacity={0.5} />
                        </TouchableOpacity>
                    </Animated.View>

                    <View style={{ height: 40 }} />
                    <Text style={{ textAlign: 'center', fontSize: 10, color: '#d1d5db', letterSpacing: 1 }}>VIGADN v{APP_VERSION}</Text>
                    <View style={{ height: 80 }} />
                </CustomScrollView>

                {/* --- MODAL NOTAS DE VERSIÓN (Migrado desde Tablero) --- */}
                <Modal visible={modalNotasVisible} animationType="fade" transparent>
                    <View style={styles.modalOverlayCierre}>
                        <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={() => setModalNotasVisible(false)} />
                        <View style={styles.modalContentCierre}>
                            <View style={styles.modalHeaderCierre}>
                                <View style={{ flex: 1 }}>
                                    <Text style={styles.modalSubtitleCierre}>Notas de Versión</Text>
                                    <Text style={styles.modalTitleCierre} numberOfLines={1}>Novedades de VigADN</Text>
                                    <Text style={styles.modalClientDate}>Versión {APP_VERSION}</Text>
                                </View>
                                <TouchableOpacity style={styles.closeBtnIcon} onPress={() => setModalNotasVisible(false)}>
                                    <FontAwesome name="times" size={16} color={COLORS.textoGris} />
                                </TouchableOpacity>
                            </View>

                            <CustomScrollView style={{ width: '100%', maxHeight: 350, marginBottom: 10, paddingRight: 5 }} showsVerticalScrollIndicator={true}>
                                {APP_RELEASE_NOTES.map((section, sectionIdx) => (
                                    <View key={`${section.sectionTitle}-${sectionIdx}`} style={{ marginBottom: 12 }}>
                                        <Text style={{ fontSize: 15, fontWeight: 'bold', color: COLORS.azul1, marginTop: 5, marginBottom: 8 }}>
                                            {section.sectionTitle} (v{APP_VERSION}):
                                        </Text>
                                        {section.items.map((item, itemIdx) => (
                                            <Text
                                                key={`${sectionIdx}-${itemIdx}`}
                                                style={{ fontSize: 14, color: COLORS.textoGris, lineHeight: 22, textAlign: 'left', marginBottom: 8 }}
                                            >
                                                • {item.title ? <Text style={{ fontWeight: 'bold' }}>{item.title}: </Text> : null}
                                                {item.description}
                                            </Text>
                                        ))}
                                    </View>
                                ))}
                            </CustomScrollView>

                            <TouchableOpacity onPress={() => Linking.openURL(APP_RELEASE_NOTES_URL)} style={{ marginBottom: 20, paddingVertical: 5 }}>
                                <Text style={{ fontSize: 14, color: COLORS.azul2, textAlign: 'center', textDecorationLine: 'underline', fontWeight: 'bold' }}>
                                    Ver todas las notas de versiones
                                </Text>
                            </TouchableOpacity>

                            <TouchableOpacity
                                style={{ width: '100%', paddingVertical: 14, borderRadius: 12, backgroundColor: COLORS.azul1, alignItems: 'center' }}
                                onPress={() => setModalNotasVisible(false)}>
                                <Text style={{ fontWeight: 'bold', color: '#fff', fontSize: 15 }}>Cerrar</Text>
                            </TouchableOpacity>
                        </View>
                    </View>
                </Modal>

                {/* --- MODAL CERRAR SESIÓN --- */}
                <Modal visible={modalLogoutVisible} animationType="fade" transparent>
                    <View style={styles.modalOverlayCierre}>
                        <TouchableOpacity
                            style={StyleSheet.absoluteFill}
                            activeOpacity={1}
                            disabled={isSyncingBeforeLogout}
                            onPress={() => {
                                if (!isSyncingBeforeLogout) setModalLogoutVisible(false);
                            }}
                        />
                        <View style={styles.modalContentCierre}>
                            <View style={styles.modalHeaderCierre}>
                                <View style={{ flex: 1 }}>
                                    <Text style={[styles.modalSubtitleCierre, { color: '#ef4444' }]}>Seguridad</Text>
                                    <Text style={styles.modalTitleCierre} numberOfLines={1}>Cerrar Sesión</Text>
                                </View>
                                <TouchableOpacity
                                    style={[styles.closeBtnIcon, isSyncingBeforeLogout && { opacity: 0.4 }]}
                                    disabled={isSyncingBeforeLogout}
                                    onPress={() => {
                                        if (!isSyncingBeforeLogout) setModalLogoutVisible(false);
                                    }}
                                >
                                    <FontAwesome name="times" size={16} color={COLORS.textoGris} />
                                </TouchableOpacity>
                            </View>

                            <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: '#fee2e2', justifyContent: 'center', alignItems: 'center', marginBottom: 15 }}>
                                <FontAwesome name="sign-out" size={28} color="#ef4444" style={{ marginLeft: 4 }} />
                            </View>

                            <Text style={{ fontSize: 16, color: COLORS.negro, textAlign: 'center', marginBottom: pendingUnsyncedCount > 0 ? 14 : 25, lineHeight: 22, paddingHorizontal: 10 }}>
                                ¿Estás seguro de que deseas salir de tu cuenta?
                            </Text>

                            {pendingUnsyncedCount > 0 && (
                                <View style={styles.reportWarningBox}>
                                    <FontAwesome name="exclamation-triangle" size={15} color="#d97706" style={{ marginRight: 8 }} />
                                    <Text style={styles.reportWarningText}>
                                        {isOnline
                                            ? `Tienes ${pendingUnsyncedCount} prospecto(s) sin sincronizar. Te recomendamos sincronizar antes de salir para no dejar datos locales.`
                                            : `Tienes ${pendingUnsyncedCount} prospecto(s) sin sincronizar (sin conexión). Al salir quedarán aislados únicamente para tu cuenta.`}
                                    </Text>
                                </View>
                            )}

                            {pendingUnsyncedCount > 0 && isOnline && (
                                <TouchableOpacity
                                    style={[
                                        { width: '100%', paddingVertical: 14, borderRadius: 12, backgroundColor: COLORS.verde, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 8, marginBottom: 10 },
                                        isSyncingBeforeLogout && { opacity: 0.6 },
                                    ]}
                                    onPress={confirmSyncAndLogout}
                                    disabled={isSyncingBeforeLogout}
                                >
                                    {isSyncingBeforeLogout ? (
                                        <ActivityIndicator size="small" color="#fff" />
                                    ) : (
                                        <FontAwesome name="cloud-upload" size={15} color="#fff" />
                                    )}
                                    <Text style={{ fontWeight: 'bold', color: '#fff', fontSize: 15 }}>
                                        {isSyncingBeforeLogout ? "Sincronizando..." : "Sincronizar y Salir"}
                                    </Text>
                                </TouchableOpacity>
                            )}

                            <View style={{ flexDirection: 'row', width: '100%', gap: 12 }}>
                                <TouchableOpacity
                                    style={[
                                        { flex: 1, paddingVertical: 14, borderRadius: 12, backgroundColor: '#f3f4f6', alignItems: 'center' },
                                        isSyncingBeforeLogout && { opacity: 0.5 },
                                    ]}
                                    onPress={() => setModalLogoutVisible(false)}
                                    disabled={isSyncingBeforeLogout}>
                                    <Text style={{ fontWeight: 'bold', color: COLORS.textoGris, fontSize: 15 }}>Cancelar</Text>
                                </TouchableOpacity>

                                <TouchableOpacity
                                    style={[
                                        { flex: 1, paddingVertical: 14, borderRadius: 12, backgroundColor: '#ef4444', alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 8 },
                                        isSyncingBeforeLogout && { opacity: 0.5 },
                                    ]}
                                    onPress={confirmLogout}
                                    disabled={isSyncingBeforeLogout}>
                                    <Text style={{ fontWeight: 'bold', color: '#fff', fontSize: 15 }}>
                                        {pendingUnsyncedCount > 0 ? "Salir sin sincronizar" : "Sí, Salir"}
                                    </Text>
                                </TouchableOpacity>
                            </View>
                        </View>
                    </View>
                </Modal>

                {/* --- MODAL ENVIAR REPORTE DE SOPORTE (API Desktop v19) --- */}
                <Modal
                    visible={modalReportVisible}
                    animationType="fade"
                    transparent
                    onRequestClose={handleCloseReportModal}
                >
                    <KeyboardAvoidingView
                        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
                        style={styles.modalOverlayCierre}
                    >
                        <TouchableOpacity
                            style={StyleSheet.absoluteFill}
                            activeOpacity={1}
                            onPress={handleCloseReportModal}
                            disabled={isSendingReport}
                        />
                        <View style={styles.modalContentCierre}>
                            <View style={styles.modalHeaderCierre}>
                                <View style={{ flex: 1 }}>
                                    <Text style={[styles.modalSubtitleCierre, { color: COLORS.verde }]}>Soporte Técnico</Text>
                                    <Text style={styles.modalTitleCierre} numberOfLines={1}>Enviar Reporte</Text>
                                </View>
                                <TouchableOpacity
                                    style={[styles.closeBtnIcon, isSendingReport && { opacity: 0.4 }]}
                                    onPress={handleCloseReportModal}
                                    disabled={isSendingReport}
                                >
                                    <FontAwesome name="times" size={16} color={COLORS.textoGris} />
                                </TouchableOpacity>
                            </View>

                            <View style={styles.reportInfoBox}>
                                <FontAwesome name="info-circle" size={16} color={COLORS.azul1} style={{ marginRight: 10, marginTop: 2 }} />
                                <Text style={styles.reportInfoText}>
                                    Se adjuntarán automáticamente la versión (v{APP_VERSION}), sistema operativo y los registros técnicos recientes. No se incluyen contraseñas ni tokens de seguridad.
                                </Text>
                            </View>

                            {!isOnline && (
                                <View style={styles.reportWarningBox}>
                                    <FontAwesome name="wifi" size={14} color="#d97706" style={{ marginRight: 8 }} />
                                    <Text style={styles.reportWarningText}>
                                        Sin conexión a internet. Conéctate para poder enviar el reporte.
                                    </Text>
                                </View>
                            )}

                            <View style={{ width: '100%', marginBottom: 16 }}>
                                <View style={styles.reportLabelRow}>
                                    <Text style={styles.reportLabel}>Descripción del problema (opcional)</Text>
                                    <Text
                                        style={[
                                            styles.reportCounter,
                                            commentCharCount >= APP_REPORT_MAX_COMMENT_CHARS && { color: '#ef4444' },
                                        ]}
                                    >
                                        {commentCharCount} / {APP_REPORT_MAX_COMMENT_CHARS}
                                    </Text>
                                </View>
                                <TextInput
                                    style={[styles.reportTextArea, isSendingReport && { opacity: 0.6 }]}
                                    placeholder="Cuéntanos qué ocurrió o qué acción estabas realizando..."
                                    placeholderTextColor="#9ca3af"
                                    multiline
                                    numberOfLines={4}
                                    maxLength={APP_REPORT_MAX_COMMENT_CHARS}
                                    textAlignVertical="top"
                                    editable={!isSendingReport}
                                    value={reportComment}
                                    onChangeText={(text) => {
                                        setReportComment(text);
                                        if (reportError) setReportError(null);
                                    }}
                                />
                            </View>

                            {reportError && (
                                <View style={styles.reportErrorBox}>
                                    <FontAwesome name="exclamation-circle" size={15} color="#ef4444" style={{ marginRight: 8, marginTop: 1 }} />
                                    <Text style={styles.reportErrorText}>{reportError}</Text>
                                </View>
                            )}

                            {isSendingReport && (
                                <View style={styles.reportProgressRow}>
                                    <ActivityIndicator size="small" color={COLORS.verde} style={{ marginRight: 10 }} />
                                    <Text style={styles.reportProgressText}>
                                        Enviando reporte al administrador... Esto puede tardar hasta 1 minuto.
                                    </Text>
                                </View>
                            )}

                            <View style={{ flexDirection: 'row', width: '100%', gap: 12 }}>
                                <TouchableOpacity
                                    style={[
                                        { flex: 1, paddingVertical: 14, borderRadius: 12, backgroundColor: '#f3f4f6', alignItems: 'center' },
                                        isSendingReport && { opacity: 0.5 },
                                    ]}
                                    onPress={handleCloseReportModal}
                                    disabled={isSendingReport}
                                >
                                    <Text style={{ fontWeight: 'bold', color: COLORS.textoGris, fontSize: 15 }}>Cancelar</Text>
                                </TouchableOpacity>

                                <TouchableOpacity
                                    style={[
                                        { flex: 1, paddingVertical: 14, borderRadius: 12, backgroundColor: COLORS.verde, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 8 },
                                        (isSendingReport || !isOnline) && { opacity: 0.5 },
                                    ]}
                                    onPress={handleSendReport}
                                    disabled={isSendingReport || !isOnline}
                                >
                                    {isSendingReport ? (
                                        <ActivityIndicator size="small" color="#fff" />
                                    ) : (
                                        <FontAwesome name="paper-plane" size={14} color="#fff" />
                                    )}
                                    <Text style={{ fontWeight: 'bold', color: '#fff', fontSize: 15 }}>
                                        {isSendingReport ? "Enviando..." : "Enviar"}
                                    </Text>
                                </TouchableOpacity>
                            </View>
                        </View>
                    </KeyboardAvoidingView>
                </Modal>
            </View>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    safeArea: {
        flex: 1,
        backgroundColor: COLORS.grisFondo,
    },
    mainContainer: {
        flex: 1,
        backgroundColor: '#fff',
        position: 'relative',
    },
    backgroundBlobContainer: {
        ...StyleSheet.absoluteFillObject,
        overflow: 'hidden',
        zIndex: -1,
    },
    blob: {
        position: 'absolute',
        width: 500,
        height: 500,
        borderRadius: 250,
        opacity: 0.2,
        ...Platform.select({ web: { filter: 'blur(80px)' }, default: {} }),
    },
    scrollContent: {
        padding: 20,
        paddingTop: 40,
        alignItems: 'center',
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        marginBottom: 30,
        alignSelf: 'flex-start',
        maxWidth: 600,
        width: '100%',
    },
    iconHeader: {
        width: 54,
        height: 54,
        borderRadius: 18,
        backgroundColor: COLORS.azul1,
        justifyContent: 'center',
        alignItems: 'center',
        marginRight: 15,
        shadowColor: COLORS.azul1,
        shadowOffset: { width: 0, height: 8 },
        shadowOpacity: 0.4,
        shadowRadius: 10,
        elevation: 8,
    },
    subtitle: {
        fontSize: 12,
        fontWeight: '700',
        color: COLORS.azul2,
        letterSpacing: 1.5,
        textTransform: 'uppercase',
    },
    title: {
        fontSize: 28,
        fontWeight: '800',
        color: COLORS.negro,
        letterSpacing: -0.5,
    },
    card: {
        width: '100%',
        maxWidth: 600,
        backgroundColor: COLORS.blanco,
        borderRadius: 26,
        marginBottom: 25,
        padding: 24,
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 12 },
        shadowOpacity: 0.08,
        shadowRadius: 24,
        elevation: 4,
        borderWidth: 1,
        borderColor: 'rgba(0,0,0,0.02)',
    },
    cardHeaderRow: {
        flexDirection: 'row',
        alignItems: 'center',
        marginBottom: 20,
        paddingBottom: 15,
        borderBottomWidth: 1,
        borderBottomColor: '#f3f4f6',
    },
    iconBox: {
        width: 32,
        height: 32,
        borderRadius: 10,
        justifyContent: 'center',
        alignItems: 'center',
        marginRight: 12,
    },
    cardTitle: {
        fontSize: 16,
        fontWeight: 'bold',
        color: COLORS.negro,
    },
    optionItem: {
        flexDirection: 'row',
        alignItems: 'center',
        backgroundColor: COLORS.blanco,
        padding: 12,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: '#f3f4f6',
    },
    optionIconContainer: {
        width: 45,
        height: 45,
        borderRadius: 12,
        backgroundColor: COLORS.grisInput,
        alignItems: 'center',
        justifyContent: 'center',
        marginRight: 15,
    },
    optionTextContainer: {
        flex: 1,
    },
    optionTitle: {
        fontSize: 16,
        fontWeight: '600',
        color: COLORS.negro,
        marginBottom: 2,
    },
    optionDesc: {
        fontSize: 13,
        color: COLORS.textoGris,
    },
    // Modal Styles
    modalOverlayCierre: {
        flex: 1,
        backgroundColor: 'rgba(0,0,0,0.5)',
        justifyContent: 'center',
        alignItems: 'center',
        padding: 20,
    },
    modalContentCierre: {
        backgroundColor: '#fff',
        borderRadius: 24,
        padding: 24,
        width: '100%',
        maxWidth: 450,
        alignItems: 'center',
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 10 },
        shadowOpacity: 0.1,
        shadowRadius: 20,
        elevation: 10,
    },
    modalHeaderCierre: {
        flexDirection: 'row',
        width: '100%',
        justifyContent: 'space-between',
        alignItems: 'flex-start',
        marginBottom: 20,
    },
    modalTitleCierre: {
        fontSize: 24,
        fontWeight: '800',
        color: COLORS.negro,
        marginBottom: 4,
    },
    modalSubtitleCierre: {
        fontSize: 14,
        color: COLORS.azul1,
        fontWeight: 'bold',
        textTransform: 'uppercase',
        letterSpacing: 1,
        marginBottom: 4,
    },
    modalClientDate: {
        fontSize: 13,
        color: COLORS.textoGris,
    },
    closeBtnIcon: {
        width: 36,
        height: 36,
        borderRadius: 18,
        backgroundColor: '#f3f4f6',
        justifyContent: 'center',
        alignItems: 'center',
    },
    reportInfoBox: {
        width: '100%',
        flexDirection: 'row',
        alignItems: 'flex-start',
        backgroundColor: '#eff6ff',
        borderRadius: 12,
        padding: 12,
        marginBottom: 14,
    },
    reportInfoText: {
        flex: 1,
        fontSize: 12,
        color: COLORS.azul1,
        lineHeight: 18,
    },
    reportWarningBox: {
        width: '100%',
        flexDirection: 'row',
        alignItems: 'center',
        backgroundColor: '#fffbeb',
        borderRadius: 12,
        padding: 10,
        marginBottom: 14,
        borderWidth: 1,
        borderColor: '#fde68a',
    },
    reportWarningText: {
        flex: 1,
        fontSize: 12,
        color: '#b45309',
        fontWeight: '600',
    },
    reportLabelRow: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        marginBottom: 6,
    },
    reportLabel: {
        fontSize: 12,
        fontWeight: '600',
        color: COLORS.textoGris,
    },
    reportCounter: {
        fontSize: 11,
        color: '#9ca3af',
        fontWeight: '600',
    },
    reportTextArea: {
        width: '100%',
        minHeight: 110,
        maxHeight: 180,
        backgroundColor: COLORS.grisInput,
        borderRadius: 12,
        padding: 12,
        fontSize: 14,
        color: COLORS.negro,
        fontWeight: '500',
    },
    reportErrorBox: {
        width: '100%',
        flexDirection: 'row',
        alignItems: 'flex-start',
        backgroundColor: '#fef2f2',
        borderRadius: 12,
        padding: 12,
        marginBottom: 14,
        borderWidth: 1,
        borderColor: '#fecaca',
    },
    reportErrorText: {
        flex: 1,
        fontSize: 13,
        color: '#b91c1c',
        lineHeight: 18,
    },
    reportProgressRow: {
        width: '100%',
        flexDirection: 'row',
        alignItems: 'center',
        marginBottom: 14,
        paddingHorizontal: 4,
    },
    reportProgressText: {
        flex: 1,
        fontSize: 12,
        color: COLORS.textoGris,
        lineHeight: 17,
    },
});
