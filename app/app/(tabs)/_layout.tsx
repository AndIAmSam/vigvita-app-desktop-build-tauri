import React, { useEffect, useRef, useState } from 'react';
import { Tabs, usePathname, useRouter, useRootNavigationState } from 'expo-router';
import { View, StyleSheet, useWindowDimensions, TouchableOpacity, Animated, Text, Image, AppState, Alert, KeyboardAvoidingView, Keyboard, Platform } from 'react-native';
import { FontAwesome } from '@expo/vector-icons';
import { useFinancialData } from '../../context/FinancialContext';

// --- COLORES ---
const COLORS = {
  active: '#8cbe27', // Verde corporativo
  activeText: '#ffffff', // Texto blanco sobre el verde
  inactive: '#94a3b8', // Gris suave
  bg: '#ffffff',
  shadow: '#000000',
};

// Mapa de iconos para no ensuciar el componente principal
const TAB_ICONS: { [key: string]: any } = {
  '0-entrevista': 'user-circle-o',
  '1-piramide': 'cubes',
  '2-educacion': 'graduation-cap',
  '3-jubilacion': 'plane',
  '4-general': 'balance-scale',
  '5-necesidades': 'pie-chart',
  '6-detalle': 'search-plus',
  '7-referidos': 'handshake-o',
  '8-tablero': 'dashboard',
  '8-tablero-demo': 'dashboard',
  '9-propuesta': 'lightbulb-o',
};

// Mapa de etiquetas cortas
const TAB_LABELS: { [key: string]: string } = {
  '0-entrevista': 'Datos Iniciales',
  '1-piramide': 'Pirámide',
  '2-educacion': 'Educ.',
  '3-jubilacion': 'Retiro',
  '4-general': 'Balance',
  '5-necesidades': 'Liquidez',
  '6-detalle': 'Análisis',
  '7-referidos': 'Cierre',
  '8-tablero': 'Panel',
  '8-tablero-demo': 'Panel',
  '9-propuesta': 'Plan',
};

// --- COMPONENTE DE BARRA PERSONALIZADA ---
function CustomTabBar({ state, descriptors, navigation }: any) {
  const { width } = useWindowDimensions();
  const { accessExpiresAt } = useFinancialData();
  const [isKeyboardVisible, setKeyboardVisible] = useState(false);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    
    const showSubscription = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      () => setKeyboardVisible(true)
    );
    const hideSubscription = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide',
      () => setKeyboardVisible(false)
    );
    
    return () => {
      showSubscription.remove();
      hideSubscription.remove();
    };
  }, []);

  const isWarningActive = accessExpiresAt && (new Date(accessExpiresAt).getTime() - Date.now() > 0);

  // Filtramos las rutas ocultas
  const visibleRoutes = state.routes.filter((r: any) => !['_sitemap', '+not-found', '9-notas', '8-tablero', '8-tablero-old', '10-configuracion'].includes(r.name));

  const totalTabs = visibleRoutes.length;

  // Diseño Responsive
  const isDesktop = width > 768;
  const isSmallMobile = width < 380;

  // Márgenes laterales de la barra
  const marginH = isDesktop ? 20 : 10;
  // Ancho real disponible para la barra
  const barWidth = width - (marginH * 2);
  // Ancho de cada pestaña individual
  const tabWidth = barWidth / totalTabs;

  // Animación de posición (translateX)
  const translateX = useRef(new Animated.Value(0)).current;

  // Sincronizar la animación con el índice activo actual
  useEffect(() => {
    Animated.spring(translateX, {
      toValue: state.index * tabWidth,
      useNativeDriver: true,
      friction: 12, // Rebote suave
      tension: 60
    }).start();
  }, [state.index, tabWidth]);

  if (isKeyboardVisible && Platform.OS !== 'web') {
    return null;
  }

  return (
    <View style={[
      styles.tabBarContainer,
      {
        bottom: isDesktop ? 20 : 10,
        left: marginH,
        right: marginH,
        height: isDesktop ? 70 : 60,
        borderRadius: 20,
      }
    ]}>

      {/* 1. EL FONDO ANIMADO (La "Cápsula" que se mueve) */}
      <Animated.View
        style={{
          position: 'absolute',
          width: tabWidth,
          height: '100%',
          left: 0,
          top: 0,
          transform: [{ translateX }],
          padding: 6, // Padding para que no toque los bordes del container
        }}
      >
        <View style={{
          flex: 1,
          backgroundColor: COLORS.active,
          borderRadius: 16, // Redondeado interno
          shadowColor: COLORS.active,
          shadowOpacity: 0.3,
          shadowOffset: { width: 0, height: 4 },
          shadowRadius: 8
        }} />
      </Animated.View>

      {/* 2. LOS BOTONES (Transparentes encima) */}
      {visibleRoutes.map((route: any, index: number) => {
        const { options } = descriptors[route.key];
        const isFocused = state.index === index;

        const onPress = () => {
          if (isWarningActive && route.name !== '7-referidos' && route.name !== '8-tablero-demo' && route.name !== '8-tablero') {
            Alert.alert(
              "Acceso Restringido",
              "Tu acceso está a punto de expirar. Solo puedes acceder al Tablero y a Referidos (Cierre)."
            );
            return;
          }

          const event = navigation.emit({
            type: 'tabPress',
            target: route.key,
            canPreventDefault: true,
          });

          if (!isFocused && !event.defaultPrevented) {
            // Navegar
            navigation.navigate(route.name, route.params);
          }
        };

        const onLongPress = () => {
          navigation.emit({
            type: 'tabLongPress',
            target: route.key,
          });
        };

        // Color dinámico: Blanco si está activo (porque el fondo es verde), Gris si no.
        const isBlocked = isWarningActive && route.name !== '7-referidos' && route.name !== '8-tablero-demo' && route.name !== '8-tablero';
        const iconColor = isBlocked ? '#d1d5db' : (isFocused ? COLORS.activeText : COLORS.inactive);
        const iconName = isBlocked ? 'lock' : (TAB_ICONS[route.name] || 'circle');
        const labelText = TAB_LABELS[route.name] || route.name;

        // Tamaño dinámico
        const iconSize = isDesktop ? 22 : (isSmallMobile ? 16 : 18);
        const fontSize = isDesktop ? 11 : (isSmallMobile ? 8 : 9);

        return (
          <TouchableOpacity
            key={route.key}
            accessibilityRole="button"
            accessibilityState={isFocused ? { selected: true } : {}}
            accessibilityLabel={options.tabBarAccessibilityLabel}
            testID={options.tabBarTestID}
            onPress={onPress}
            onLongPress={onLongPress}
            style={[styles.tabItem, { opacity: isBlocked ? 0.5 : 1 }]}
            activeOpacity={isBlocked ? 0.5 : 0.8} // Feedback táctil sutil
          >
            <View style={{ alignItems: 'center', justifyContent: 'center' }}>
              <FontAwesome name={iconName} size={iconSize} color={iconColor} style={{ marginBottom: 4 }} />


              <Text style={{
                color: iconColor,
                fontSize: fontSize,
                fontWeight: isFocused ? 'bold' : 'normal'
              }} numberOfLines={1}>
                {labelText}
              </Text>
            </View>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

const AccessWarningBanner = ({ expiresAt }: { expiresAt: string | null }) => {
  if (!expiresAt) return null;
  const diff = new Date(expiresAt).getTime() - Date.now();
  if (diff <= 0) return null;
  const daysLeft = Math.floor(diff / (1000 * 60 * 60 * 24));
  const hoursLeft = Math.floor((diff / (1000 * 60 * 60)) % 24);
  const msg = daysLeft > 0 ? `Tu acceso expira en ${daysLeft} días y ${hoursLeft} horas.` : `Tu acceso expira en ${hoursLeft} horas.`;
  return (
    <View style={{ backgroundColor: '#ef4444', padding: 8, alignItems: 'center', zIndex: 100 }}>
      <Text style={{ color: '#fff', fontWeight: 'bold', fontSize: 13 }}>⚠️ {msg}</Text>
      <Text style={{ color: '#fff', fontSize: 10, marginTop: 2, fontStyle: 'italic' }}>Si crees que es un error, contacta al soporte.</Text>
    </View>
  );
};

// --- EXPORTACIÓN PRINCIPAL ---
export default function TabLayout() {
  const { isInitialized, lastSyncTime, syncStatus, isOnline, advisor, validateSession, logout, accessExpiresAt } = useFinancialData();
  const pathname = usePathname();
  const router = useRouter();
  const rootNavigationState = useRootNavigationState();
  const showAdvisorBadge = advisor?.nombre && !pathname.includes('8-tablero-demo');

  // --- GUARDIÁN DE SESIÓN ACTIVO ---
  // Se dispara al montar, periódicamente cada 5 minutos, y al volver a la app.
  useEffect(() => {
    // Si el enrutador de Expo no ha terminado de montar la aplicación, o si localforage sigue leyendo la memoria, abortamos.
    // Esto evita: "Attempted to navigate before mounting the Root Layout component"
    if (!rootNavigationState?.key || !isInitialized) return;

    // Si ya no hay usuario (ej. acaba de ser expulsado), lo enviamos al index PERO ABORTAMOS AQUÍ MISMO.
    // No registramos ningún cronómetro setInterval ni nada, porque ya está desconectado.
    if (!advisor) {
      router.replace('/');
      return;
    }

    let mounted = true;
    let intervalId: any;

    const verifyAccess = async () => {
      const isValid = await validateSession();
      if (!isValid) {
        console.warn("🔒 SESIÓN DECLINADA: Expulsando usuario.");
        if (mounted) router.replace('/');
      }
    };

    // 1. Verificación inmediata al montar 
    verifyAccess();

    // 2. Verificación periódica (cada 5 minutos) por si el usuario se queda quieto
    // Reducido a 300s para no asfixiar la conexión y evitar cierres abruptos por Rate Limit 429
    intervalId = setInterval(() => {
      verifyAccess();
    }, 300000);

    // 3. Verificación al traer la app del fondo (background -> active)
    const subscription = AppState.addEventListener("change", (nextAppState) => {
      if (nextAppState === "active") {
        verifyAccess();
      }
    });

    return () => { 
      mounted = false; 
      clearInterval(intervalId);
      subscription.remove();
    };
  }, [advisor, rootNavigationState?.key, isInitialized]);


  return (
    <View style={{ flex: 1 }}>
      <AccessWarningBanner expiresAt={accessExpiresAt} />
      <View style={{ flex: 1 }}>
        <Tabs
        tabBar={props => <CustomTabBar {...props} />}
        screenOptions={{
          headerShown: false, // Ocultar header por defecto
          tabBarHideOnKeyboard: true, // Ocultar en teclado
        }}
      >
        {/* Definición simple de rutas, ya que el diseño lo controla CustomTabBar */}
        <Tabs.Screen name="0-entrevista" />
        <Tabs.Screen name="1-piramide" />
        <Tabs.Screen name="2-educacion" />
        <Tabs.Screen name="3-jubilacion" />
        <Tabs.Screen name="4-general" />
        <Tabs.Screen name="5-necesidades" />
        <Tabs.Screen name="6-detalle" />
        <Tabs.Screen name="9-propuesta" />
        <Tabs.Screen name="7-referidos" />
        <Tabs.Screen name="8-tablero-demo" />

        {/* Rutas ocultas del TabBar */}
        <Tabs.Screen name="8-tablero" options={{ href: null }} />
        <Tabs.Screen name="8-tablero-old" options={{ href: null }} />
        <Tabs.Screen name="9-notas" options={{ href: null }} />
        <Tabs.Screen name="10-configuracion" options={{ href: null }} />
      </Tabs>
      </View>

      {/* Indicador de estado de conexión/sincronización — SIEMPRE visible en tablero */}
      {pathname.includes('8-tablero-demo') && (() => {
        let icon: string;
        let iconColor: string;
        let label: string;
        let labelColor: string;
        let bgColor = 'rgba(255, 255, 255, 0.85)';
        let borderColor = 'transparent';

        if (advisor?.training) {
          // Modo capacitación (Advisor_Trainee / Training): solo local, sin sincronización a la nube
          icon = 'graduation-cap';
          iconColor = '#e11d48';
          label = 'Modo capacitación (solo local)';
          labelColor = '#be123c';
          bgColor = 'rgba(255, 241, 242, 0.95)';
          borderColor = '#fda4af';
        } else if (!isOnline) {
          // Sin conexión
          icon = 'wifi';
          iconColor = '#f59e0b';
          label = 'Modo offline';
          labelColor = '#d97706';
          bgColor = 'rgba(255, 247, 237, 0.95)';
          borderColor = '#fed7aa';
        } else if (syncStatus === 'syncing') {
          // Sincronizando activamente
          icon = 'refresh';
          iconColor = '#f59e0b';
          label = 'Sincronizando...';
          labelColor = '#f59e0b';
        } else if (syncStatus === 'pending') {
          // Hay datos pendientes por subir
          icon = 'clock-o';
          iconColor = '#f59e0b';
          label = 'Pendiente de sincronizar';
          labelColor = '#d97706';
          bgColor = 'rgba(255, 251, 235, 0.95)';
          borderColor = '#fde68a';
        } else if (lastSyncTime) {
          // Sincronizado con hora registrada
          icon = 'check-circle';
          iconColor = COLORS.active;
          label = `Sincronizado: ${lastSyncTime}`;
          labelColor = '#64748b';
        } else {
          // Online pero aún no ha sincronizado en esta sesión
          icon = 'signal';
          iconColor = COLORS.active;
          label = 'Conectado';
          labelColor = '#64748b';
        }

        return (
          <View style={[styles.syncIndicator, { backgroundColor: bgColor, borderWidth: borderColor !== 'transparent' ? 1 : 0, borderColor }]}>
            <FontAwesome name={icon as any} size={10} color={iconColor} style={{ marginRight: 4 }} />
            <Text style={[styles.syncIndicatorText, { color: labelColor }]}>{label}</Text>
          </View>
        );
      })()}

      {/* Logos + nombre del asesor - esquina superior derecha, apilados */}
      {showAdvisorBadge && (
        <View style={styles.brandingStack}>
          <View style={styles.logosBadge}>
            <Image source={require('../../assets/logo.png')} style={styles.logosBadgeImg} resizeMode="contain" />
            <View style={styles.logosBadgeDivider} />
            <Image source={require('../../assets/metlife-logo.png')} style={styles.logosBadgeImg} resizeMode="contain" />
          </View>
          <View style={styles.advisorBadge}>
            <FontAwesome name="user" size={9} color="#94a3b8" style={{ marginRight: 5 }} />
            <Text style={styles.advisorBadgeText}>{advisor.nombre}</Text>
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  tabBarContainer: {
    position: 'absolute',
    flexDirection: 'row',
    backgroundColor: 'rgba(255, 255, 255, 0.95)', // Fondo semitransparente
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.1,
    shadowRadius: 15,
    elevation: 10,
    alignItems: 'center',
    justifyContent: 'space-between',
    borderColor: 'rgba(0,0,0,0.05)',
    borderWidth: 1,
    overflow: 'hidden' // Importante para que la animación no se salga
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    height: '100%',
    zIndex: 10, // Asegura que el botón esté encima del fondo animado
  },
  syncIndicator: {
    position: 'absolute',
    top: 40, // Espacio suficiente para notches en iOS/Android
    right: 20,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.85)',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 12,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 3,
    zIndex: 999,
  },
  syncIndicatorText: {
    fontSize: 10,
    color: '#64748b',
    fontWeight: '500',
  },
  brandingStack: {
    position: 'absolute',
    top: 8,
    right: 12,
    alignItems: 'flex-end',
    zIndex: 999,
    maxWidth: '45%',
  },
  logosBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.85)',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 4,
    elevation: 2,
  },
  logosBadgeImg: {
    width: 55,
    height: 30,
    opacity: 0.9,
  },
  logosBadgeDivider: {
    width: 1,
    height: 20,
    backgroundColor: '#e5e7eb',
    marginHorizontal: 8,
  },
  advisorBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.9)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 10,
    marginTop: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.05,
    shadowRadius: 3,
    elevation: 1,
  },
  advisorBadgeText: {
    fontSize: 11,
    color: '#64748b',
    fontWeight: '600',
  },
});