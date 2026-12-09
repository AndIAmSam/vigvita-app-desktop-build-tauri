import React, { useState, useEffect, useRef } from 'react';
import {
    View, Text, TextInput, TouchableOpacity, StyleSheet,
    KeyboardAvoidingView, Platform, Animated, Image, Dimensions, Linking, Modal
} from 'react-native';
import { useRouter } from 'expo-router';
import { FontAwesome } from '@expo/vector-icons';
import { useFinancialData } from '../context/FinancialContext';
import {
    PRIVACY_POLICY_URL,
    TERMS_AND_CONDITIONS_URL,
    LEGAL_CONSENT_VERSION,
} from '../constants/AppInfo';
import {
    LEGAL_CONSENT_REQUIRED_ERROR,
    LegalConsentMap,
    readLegalConsentMap,
    isLegalConsentAcceptedInMap,
    saveLegalConsentForUser,
    openExternalUrl,
} from '../utils/legalConsent';

import { MovingBackground } from '../components/MovingBackground';
import { BlurView } from 'expo-blur';


const { height } = Dimensions.get('window');

const COLORS = {
    azul1: '#2665ad',
    azul2: '#0e8ece',
    verde: '#8cbe27',
    negro: '#161616',
    grisInput: '#F3F4F6',
    blanco: '#FFFFFF',
    textoGris: '#6b7280',
};

export default function LoginScreen() {
    const router = useRouter();
    const { login, isAuthenticated, bypassLoginForDev } = useFinancialData();

    // Si ya está autenticado (y la sesión es válida), redirigir
    useEffect(() => {
        if (isAuthenticated) router.replace('/(tabs)/8-tablero-demo');
    }, [isAuthenticated]);

    // Estados
    const [email, setEmail] = useState("");
    const [password, setPassword] = useState("");
    const [loading, setLoading] = useState(false);
    const [errorMessage, setErrorMessage] = useState("");
    const [devModalVisible, setDevModalVisible] = useState(false);
    const [acceptedLegal, setAcceptedLegal] = useState(false);

    const consentMapRef = useRef<LegalConsentMap>(Object.create(null));
    const consentSourceRef = useRef<'none' | 'remembered' | 'manual'>('none');
    const manualConsentEmailRef = useRef("");
    const emailRef = useRef("");

    // Cargar aceptaciones legales previas guardadas localmente en este dispositivo
    useEffect(() => {
        let mounted = true;
        readLegalConsentMap().then((map) => {
            if (!mounted) return;
            consentMapRef.current = map;
            if (
                consentSourceRef.current === 'none' &&
                isLegalConsentAcceptedInMap(map, emailRef.current, LEGAL_CONSENT_VERSION)
            ) {
                consentSourceRef.current = 'remembered';
                setAcceptedLegal(true);
            }
        });
        return () => {
            mounted = false;
        };
    }, []);

    // Animaciones
    const fadeAnim = useRef(new Animated.Value(0)).current;
    const slideAnim = useRef(new Animated.Value(30)).current; // Menos distancia para que sea sutil

    useEffect(() => {
        Animated.parallel([
            Animated.timing(fadeAnim, { toValue: 1, duration: 800, useNativeDriver: Platform.OS !== 'web' }),
            Animated.spring(slideAnim, { toValue: 0, friction: 8, tension: 40, useNativeDriver: Platform.OS !== 'web' })
        ]).start();
    }, []);

    const handleEmailChange = (text: string) => {
        emailRef.current = text;
        setEmail(text);
        setErrorMessage("");

        const normalized = text.trim().toLowerCase();
        if (isLegalConsentAcceptedInMap(consentMapRef.current, normalized, LEGAL_CONSENT_VERSION)) {
            consentSourceRef.current = 'remembered';
            setAcceptedLegal(true);
        } else if (consentSourceRef.current === 'remembered') {
            consentSourceRef.current = 'none';
            setAcceptedLegal(false);
        } else if (
            consentSourceRef.current === 'manual' &&
            manualConsentEmailRef.current.includes('@') &&
            !normalized
        ) {
            consentSourceRef.current = 'none';
            manualConsentEmailRef.current = "";
            setAcceptedLegal(false);
        }
    };

    const toggleLegalConsent = () => {
        if (loading) return;
        setAcceptedLegal((prev) => {
            const next = !prev;
            if (next) {
                consentSourceRef.current = 'manual';
                manualConsentEmailRef.current = emailRef.current.trim().toLowerCase();
            } else {
                consentSourceRef.current = 'none';
                manualConsentEmailRef.current = "";
            }
            return next;
        });
        setErrorMessage("");
    };

    const handleOpenPrivacyPolicy = () => {
        openExternalUrl(PRIVACY_POLICY_URL);
    };

    const handleOpenTermsAndConditions = () => {
        openExternalUrl(TERMS_AND_CONDITIONS_URL);
    };

    const handleLogin = async () => {
        setErrorMessage("");
        if (!email.trim() || !password.trim()) {
            setErrorMessage("Por favor ingresa tus credenciales.");
            return;
        }
        if (!acceptedLegal) {
            setErrorMessage(LEGAL_CONSENT_REQUIRED_ERROR);
            return;
        }
        setLoading(true);
        const normalizedEmail = email.trim().toLowerCase();
        const result = await login(normalizedEmail, password);
        setLoading(false);
        if (result.success) {
            await saveLegalConsentForUser(normalizedEmail, LEGAL_CONSENT_VERSION);
            router.replace('/(tabs)/8-tablero-demo');
        } else {
            switch (result.error) {
                case 'invalid_credentials':
                    setErrorMessage("El correo no existe o la contraseña es incorrecta.");
                    break;
                case 'employment_period_ended':
                    setErrorMessage("Tu periodo de acceso ha expirado.");
                    break;
                case 'missing_required_fields':
                    setErrorMessage("Faltan campos requeridos.");
                    break;
                case 'rate_limited':
                    setErrorMessage("Demasiados intentos. Espera unos segundos e intenta de nuevo.");
                    break;
                case 'network_error':
                    setErrorMessage("Error de red. Verifica tu conexión.");
                    break;
                default:
                    if (result.error && result.error.toLowerCase().includes('red')) {
                        setErrorMessage("Error de red. Verifica tu conexión.");
                    } else {
                        setErrorMessage("Error interno al iniciar sesión.");
                    }
            }
        }
    };

    const handleForgotPassword = () => {
        Linking.openURL('https://panel.vigvita.com.mx/forgot-password');
    };

    return (
        <View style={styles.mainContainer}>

            {/* --- FONDO ATMOSFÉRICO --- */}
            <View style={styles.backgroundBlobContainer}>
                <View style={[styles.blob, { backgroundColor: COLORS.azul1, top: -50, left: -50, width: 400, height: 400, borderRadius: 200, opacity: 0.3 }]} />
                <View style={[styles.blob, { backgroundColor: COLORS.azul2, top: '40%', right: -150, width: 350, height: 350, borderRadius: 175, opacity: 0.3 }]} />
                <View style={[styles.blob, { backgroundColor: COLORS.verde, top: -300, right: -150, width: 500, height: 500, borderRadius: 250, opacity: 0.3 }]} />
                <View style={[styles.blob, { backgroundColor: COLORS.verde, bottom: -100, left: '10%', width: 500, height: 500, borderRadius: 250, opacity: 0.3 }]} />
            </View>

            {/* FONDO ANIMADO */}
            {/* <MovingBackground /> */}

            {/* CAPA DE BLUR (efecto vidrio, opcional pero recomendado) */}
            {/* <BlurView
                intensity={80}
                tint="light"
                style={StyleSheet.absoluteFill}
            /> */}


            <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.container}>

                {/* CONTENEDOR PRINCIPAL: CENTRADO */}
                <View style={styles.content}>

                    {/* BLOQUE CENTRAL */}
                    <Animated.View style={[styles.centerBlock, { opacity: fadeAnim, transform: [{ translateY: slideAnim }] }]}>

                        {/* CARD DE ACCESO CON TODO ADENTRO */}
                        <View style={styles.loginCard}>
                            {/* 1. LOGO PRINCIPAL */}
                            <View style={styles.logoContainer}>
                                <Image
                                    source={require('../assets/logo.png')}
                                    style={styles.mainLogo}
                                    resizeMode="contain"
                                />
                                <Text style={styles.appName}>VigADN</Text>
                                <Text style={styles.appSubtitle}>Desktop</Text>
                            </View>

                            {/* <Text style={styles.cardTitle}>Bienvenido</Text> */}

                            {errorMessage ? (
                                <Text style={styles.errorText}>{errorMessage}</Text>
                            ) : null}

                            <View style={styles.inputWrapper}>
                                <FontAwesome name="envelope-o" size={18} color={COLORS.azul1} style={styles.inputIcon} />
                                <TextInput
                                    style={styles.input}
                                    placeholder="Correo Electrónico"
                                    placeholderTextColor="#9ca3af"
                                    value={email}
                                    onChangeText={handleEmailChange}
                                    autoCapitalize="none"
                                    keyboardType="email-address"
                                />
                            </View>

                            <View style={styles.inputWrapper}>
                                <FontAwesome name="lock" size={20} color={COLORS.azul1} style={styles.inputIcon} />
                                <TextInput
                                    style={styles.input}
                                    placeholder="Contraseña"
                                    placeholderTextColor="#9ca3af"
                                    value={password}
                                    onChangeText={(text) => { setPassword(text); setErrorMessage(""); }}
                                    secureTextEntry
                                />
                            </View>

                            <View style={styles.legalConsentContainer}>
                                <TouchableOpacity
                                    testID="legal-consent-checkbox"
                                    style={[styles.checkboxBox, acceptedLegal && styles.checkboxBoxChecked]}
                                    onPress={toggleLegalConsent}
                                    disabled={loading}
                                    activeOpacity={0.7}
                                    accessibilityRole="checkbox"
                                    accessibilityState={{ checked: acceptedLegal }}
                                    accessibilityLabel="He leído y acepto el Aviso de Privacidad y los Términos y Condiciones."
                                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                                >
                                    {acceptedLegal && <FontAwesome name="check" size={12} color="#fff" />}
                                </TouchableOpacity>
                                <Text style={styles.legalConsentText}>
                                    <Text onPress={toggleLegalConsent}>He leído y acepto el </Text>
                                    <Text
                                        style={styles.linkText}
                                        accessibilityRole="link"
                                        onPress={handleOpenPrivacyPolicy}
                                    >
                                        Aviso de Privacidad
                                    </Text>
                                    <Text onPress={toggleLegalConsent}> y los </Text>
                                    <Text
                                        style={styles.linkText}
                                        accessibilityRole="link"
                                        onPress={handleOpenTermsAndConditions}
                                    >
                                        Términos y Condiciones
                                    </Text>
                                    <Text onPress={toggleLegalConsent}>.</Text>
                                </Text>
                            </View>

                            <TouchableOpacity
                                style={[styles.loginButton, loading && { opacity: 0.7 }]}
                                onPress={handleLogin}
                                disabled={loading}
                            >
                                <Text style={styles.loginButtonText}>{loading ? "VERIFICANDO..." : "INICIAR SESIÓN"}</Text>
                                {!loading && <FontAwesome name="arrow-right" size={14} color="#fff" />}
                            </TouchableOpacity>

                            {/* Botón Olvidé Contraseña */}
                            <TouchableOpacity style={styles.forgotBtn} onPress={handleForgotPassword}>
                                <Text style={styles.forgotText}>¿Olvidaste tu contraseña?</Text>
                            </TouchableOpacity>

                            {/* Disclaimer de Privacidad y Términos */}
                            {/* <View style={styles.disclaimerContainer}>
                                <Text style={styles.disclaimerText}>
                                    Al iniciar sesión, aceptas nuestra{' '}
                                    <Text style={styles.linkText} onPress={() => Linking.openURL('https://panel.vigvita.com.mx/privacy-policy')}>
                                        Política de Privacidad
                                    </Text>
                                    {' '}y nuestros{' '}
                                    <Text style={styles.linkText} onPress={() => Linking.openURL('https://panel.vigvita.com.mx/terms-and-conditions')}>
                                        Términos y Condiciones de Uso
                                    </Text>.
                                </Text>
                            </View> */}

                            {/* DEV OVERRIDE BOTON */}
                            {__DEV__ && (
                                <TouchableOpacity
                                    style={[styles.loginButton, { backgroundColor: '#f59e0b', marginTop: 20 }]}
                                    onPress={() => setDevModalVisible(true)}
                                >
                                    <FontAwesome name="code" size={14} color="#fff" />
                                    <Text style={styles.loginButtonText}>ENTRAR MODO DEV</Text>
                                </TouchableOpacity>
                            )}

                            {/* 3. FOOTER (SEGUNDO LOGO) */}
                            <View style={styles.footerInnerBlock}>
                                <Text style={styles.poweredText}></Text>
                                {/* SEGUNDO LOGO */}
                                <Image
                                    source={require('../assets/metlife-logo.png')} // Asegúrate de tener este archivo
                                    style={styles.secondaryLogo}
                                    resizeMode="contain"
                                />
                            </View>
                        </View>

                    </Animated.View>

                </View>
            </KeyboardAvoidingView>

            {/* MODAL DEV MODE (estrictamente eliminado en builds de producción) */}
            {__DEV__ && (
                <Modal visible={devModalVisible} animationType="fade" transparent>
                    <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', alignItems: 'center' }}>
                        <View style={{ backgroundColor: '#fff', padding: 25, borderRadius: 20, width: '85%', alignItems: 'center', shadowColor: '#000', shadowOffset: { width: 0, height: 10 }, shadowOpacity: 0.1, shadowRadius: 20, elevation: 10 }}>
                            <FontAwesome name="code" size={36} color="#f59e0b" style={{ marginBottom: 15 }} />
                            <Text style={{ fontSize: 20, fontWeight: '900', marginBottom: 5 }}>Modo Desarrollador</Text>
                            <Text style={{ fontSize: 13, color: '#6b7280', textAlign: 'center', marginBottom: 25 }}>Elige con qué rol deseas iniciar sesión localmente para pruebas.</Text>

                            <TouchableOpacity style={[styles.loginButton, { width: '100%', marginBottom: 12, backgroundColor: '#2665ad' }]} onPress={async () => { setDevModalVisible(false); await bypassLoginForDev('lider'); router.replace('/(tabs)/8-tablero-demo'); }}>
                                <FontAwesome name="star" size={14} color="#fff" style={{ marginRight: 8 }} />
                                <Text style={styles.loginButtonText}>Líder de Equipo</Text>
                            </TouchableOpacity>

                            <TouchableOpacity style={[styles.loginButton, { width: '100%', marginBottom: 12, backgroundColor: '#0e8ece' }]} onPress={async () => { setDevModalVisible(false); await bypassLoginForDev('asesor'); router.replace('/(tabs)/8-tablero-demo'); }}>
                                <FontAwesome name="user" size={14} color="#fff" style={{ marginRight: 8 }} />
                                <Text style={styles.loginButtonText}>Asesor Normal</Text>
                            </TouchableOpacity>

                            <TouchableOpacity style={[styles.loginButton, { width: '100%', marginBottom: 25, backgroundColor: '#e11d48' }]} onPress={async () => { setDevModalVisible(false); await bypassLoginForDev('training'); router.replace('/(tabs)/8-tablero-demo'); }}>
                                <FontAwesome name="graduation-cap" size={14} color="#fff" style={{ marginRight: 8 }} />
                                <Text style={styles.loginButtonText}>Asesor en Capacitación</Text>
                            </TouchableOpacity>

                            <TouchableOpacity onPress={() => setDevModalVisible(false)} style={{ padding: 10 }}>
                                <Text style={{ color: '#6b7280', fontWeight: 'bold' }}>Cancelar</Text>
                            </TouchableOpacity>
                        </View>
                    </View>
                </Modal>
            )}
        </View>
    );
}

const styles = StyleSheet.create({
    mainContainer: { flex: 1, backgroundColor: '#fff' },
    backgroundBlobContainer: { ...StyleSheet.absoluteFillObject, overflow: 'hidden', zIndex: -1 },
    blob: { position: 'absolute', ...Platform.select({ web: { filter: 'blur(80px)' }, default: {} }) },

    container: { flex: 1 },
    content: { flex: 1, justifyContent: 'center', padding: 20, backgroundColor: 'rgba(255,255,255,0.25)', },

    // Bloque Central Agrupado (Logo + Card)
    centerBlock: { alignItems: 'center', width: '100%', maxWidth: 400, alignSelf: 'center' },

    // Logo Principal
    logoContainer: { alignItems: 'center', marginBottom: 30 },
    mainLogo: { width: 160, height: 160, marginBottom: 10 },
    appName: { fontSize: 22, fontWeight: '900', color: COLORS.negro, letterSpacing: 1 },
    appSubtitle: { fontSize: 12, fontWeight: '700', color: COLORS.azul1, letterSpacing: 3, marginTop: 5 },

    // Card Login
    loginCard: {
        width: '100%',
        backgroundColor: 'rgba(255,255,255,0.75)',
        borderRadius: 24,
        padding: 30,
        // Sombra suave estilo Apple
        shadowColor: "#2665ad",
        shadowOffset: { width: 0, height: 10 },
        shadowOpacity: 0.08,
        shadowRadius: 20,
        elevation: 8,
        borderWidth: 1,
        borderColor: '#fff'
    },
    cardTitle: { fontSize: 18, fontWeight: 'bold', color: COLORS.negro, marginBottom: 20, textAlign: 'center' },
    errorText: { color: '#ef4444', fontSize: 13, textAlign: 'center', marginBottom: 15, fontWeight: '500' },

    inputWrapper: {
        flexDirection: 'row',
        alignItems: 'center',
        backgroundColor: '#f9fafb',
        borderRadius: 14,
        height: 55,
        marginBottom: 15,
        borderWidth: 1,
        borderColor: '#e5e7eb',
        paddingHorizontal: 15
    },
    inputIcon: { width: 24, textAlign: 'center', marginRight: 10 },
    input: { flex: 1, fontSize: 16, color: COLORS.negro, height: '100%', fontWeight: '500' },

    loginButton: {
        backgroundColor: COLORS.negro,
        height: 55,
        borderRadius: 14,
        flexDirection: 'row',
        justifyContent: 'center',
        alignItems: 'center',
        marginTop: 10,
        gap: 10,
        shadowColor: COLORS.negro,
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.2,
        shadowRadius: 8,
        elevation: 4
    },
    loginButtonText: { color: '#fff', fontSize: 14, fontWeight: 'bold', letterSpacing: 1 },

    forgotBtn: { marginTop: 20, alignItems: 'center' },
    forgotText: { color: COLORS.azul1, fontSize: 13, fontWeight: '600' },

    disclaimerContainer: { marginTop: 25, paddingHorizontal: 5 },
    disclaimerText: { fontSize: 11, color: COLORS.textoGris, textAlign: 'center', lineHeight: 16 },
    linkText: { color: COLORS.azul1, fontWeight: '600', textDecorationLine: 'underline' },
    legalConsentContainer: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        marginTop: 2,
        marginBottom: 12,
        paddingHorizontal: 2,
        gap: 10,
    },
    checkboxBox: {
        width: 20,
        height: 20,
        borderRadius: 6,
        borderWidth: 1.5,
        borderColor: '#9ca3af',
        backgroundColor: '#ffffff',
        alignItems: 'center',
        justifyContent: 'center',
        marginTop: 1,
    },
    checkboxBoxChecked: {
        backgroundColor: COLORS.azul1,
        borderColor: COLORS.azul1,
    },
    legalConsentText: {
        flex: 1,
        fontSize: 12,
        color: COLORS.textoGris,
        lineHeight: 18,
    },

    // Footer
    footerInnerBlock: {
        marginTop: 30,
        alignItems: 'center',
        opacity: 0.8
    },
    poweredText: { fontSize: 10, color: '#9ca3af', marginBottom: 5, fontStyle: 'italic' },
    secondaryLogo: { height: 40, width: 120, marginBottom: 5 }, // Ajusta el width según tu logo real
    versionText: { fontSize: 10, color: '#9ca3af' }
});