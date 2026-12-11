// Avisos nativos (Android): notificaciones locales programadas con expo-notifications.
// Sin FCM ni servidor: el motor on-device (src/local/proactive) decide que avisar y este
// archivo solo aporta el Notifier que habla con el sistema operativo.
//
// Decision 1 del documento de diseno TDAH: nada interrumpe sin permiso. El
// permiso se pide solo cuando el usuario lo acepta: en Ajustes (enablePush) o
// en la pregunta unica de la primera apertura (offerPushOnce); al arrancar,
// resumePush solo retoma lo que ya activo. Por defecto los avisos no suenan.
import Constants, { ExecutionEnvironment } from "expo-constants";
import * as IntentLauncher from "expo-intent-launcher";
import { Alert, Linking, Platform } from "react-native";

import { getJSON, setJSON } from "../services/localStore";
import { evaluateNow, setNotifier, setSoundPreference, syncScheduledNotifications } from "../local/proactive/engine";
import type { Notifier } from "../local/proactive/engine";
import { registerBackgroundTick, unregisterBackgroundTick } from "./backgroundTick";

// El canal se elige segun la preferencia de sonido.
export const CHANNEL_SILENT = "avisos_silencio";
export const CHANNEL_SOUND = "avisos_sonido";
const LEGACY_CHANNEL = "proactive";

const PREFS_KEY = "ase3_push";

export interface PushPrefs {
  enabled: boolean;
  sound: boolean;
  bubble: boolean;
}

const DEFAULT_PREFS: PushPrefs = { enabled: false, sound: false, bubble: false };

export function isPushSupported(): boolean {
  return Platform.OS === "android" && !inExpoGo;
}

// Burbujas de chat: Android 11 (API 30) en adelante.
export function isBubbleSupported(): boolean {
  return isPushSupported() && Number(Platform.Version) >= 30;
}

export function getPushPrefs(): PushPrefs {
  return { ...DEFAULT_PREFS, ...getJSON<Partial<PushPrefs>>(PREFS_KEY, {}) };
}

function savePushPrefs(prefs: PushPrefs): void {
  setJSON(PREFS_KEY, prefs);
}

// expo-notifications lanza una excepcion fatal con solo importarse dentro de
// Expo Go (el push remoto se quito en SDK 53), asi que se carga con require la
// primera vez que se usa y solo en un build real. En Expo Go el push queda
// desactivado (isPushSupported() = false) y la app funciona igual.
type NotificationsModule = typeof import("expo-notifications");

const inExpoGo = Constants.executionEnvironment === ExecutionEnvironment.StoreClient;

let loaded: NotificationsModule | null = null;
function Notifications(): NotificationsModule {
  if (!loaded) {
    loaded = require("expo-notifications") as NotificationsModule;
    loaded.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: getPushPrefs().sound,
        shouldSetBadge: false,
      }),
    });
  }
  return loaded;
}

async function ensureChannels(): Promise<void> {
  if (Platform.OS !== "android") return;
  await Notifications().setNotificationChannelAsync(CHANNEL_SILENT, {
    name: "Avisos sin sonido",
    importance: Notifications().AndroidImportance.DEFAULT,
    sound: null,
    enableVibrate: false,
  });
  await Notifications().setNotificationChannelAsync(CHANNEL_SOUND, {
    name: "Avisos con sonido",
    importance: Notifications().AndroidImportance.HIGH,
    vibrationPattern: [0, 250, 250, 250],
  });
  // El canal anterior sonaba siempre; Android no deja bajarle el volumen
  // desde la app, asi que se reemplaza por los dos de arriba.
  await Notifications().deleteNotificationChannelAsync(LEGACY_CHANNEL).catch(() => {});
}

const channelFor = (sound: boolean) => (sound ? CHANNEL_SOUND : CHANNEL_SILENT);

function createNotifier(): Notifier {
  return {
    async show(n) {
      await Notifications().scheduleNotificationAsync({
        identifier: n.id,
        content: { title: n.title, body: n.body, data: n.data, sound: n.sound },
        trigger: { channelId: channelFor(n.sound) },
      });
    },
    async schedule(n) {
      const N = Notifications();
      return N.scheduleNotificationAsync({
        identifier: n.id,
        content: { title: n.title, body: n.body, data: n.data, sound: n.sound },
        trigger: {
          type: N.SchedulableTriggerInputTypes.DATE,
          date: n.fireAt,
          channelId: channelFor(n.sound),
        },
      });
    },
    async cancelAll() {
      await Notifications().cancelAllScheduledNotificationsAsync();
    },
  };
}

let active = false;

/** Registra el Notifier, reprograma lo pendiente y evalua las reglas ahora. */
async function activate(): Promise<void> {
  await ensureChannels();
  setNotifier(createNotifier());
  setSoundPreference(() => getPushPrefs().sound);
  active = true;
  await syncScheduledNotifications();
  await evaluateNow();
  await registerBackgroundTick();
}

/** Prepara el notifier dentro del JS sin interfaz que lanza el tick periodico. Devuelve false si
 * los avisos estan apagados o sin permiso. */
export async function activateForBackground(): Promise<boolean> {
  if (!isPushSupported() || !getPushPrefs().enabled) return false;
  const { status } = await Notifications().getPermissionsAsync();
  if (status !== "granted") return false;
  await ensureChannels();
  setNotifier(createNotifier());
  setSoundPreference(() => getPushPrefs().sound);
  active = true;
  return true;
}

/** Sync + evaluacion tras crear o modificar datos. Nunca lanza. */
export async function refreshProactive(): Promise<void> {
  if (!active || !isPushSupported() || !getPushPrefs().enabled) return;
  try {
    await syncScheduledNotifications();
    await evaluateNow();
  } catch {
    // Los avisos son best-effort: un fallo aqui no debe romper la accion del usuario.
  }
}

/** Al abrir la app: retoma los avisos solo si el usuario ya los activo y el
 * permiso sigue concedido (reprograma y evalua). Nunca muestra el dialogo de permiso. */
export async function resumePush(): Promise<void> {
  if (!isPushSupported()) return;
  const stored = getJSON<Partial<PushPrefs> | null>(PREFS_KEY, null);
  const { status } = await Notifications().getPermissionsAsync();
  // Instalaciones anteriores (sin preferencia guardada) que ya habian
  // concedido el permiso: se mantienen los avisos, pero sin sonido.
  const prefs = stored ? getPushPrefs() : { ...DEFAULT_PREFS, enabled: status === "granted" };
  if (!stored) savePushPrefs(prefs);
  if (!prefs.enabled || status !== "granted") return;
  await activate();
}

/** Desde el interruptor de Ajustes: aqui si se pide el permiso. Devuelve
 * false si el usuario lo nego. */
export async function enablePush(sound: boolean): Promise<boolean> {
  // En Android 13+ el dialogo solo aparece si ya existe un canal.
  await ensureChannels();
  let { status } = await Notifications().getPermissionsAsync();
  if (status !== "granted") ({ status } = await Notifications().requestPermissionsAsync());
  if (status !== "granted") {
    savePushPrefs({ ...getPushPrefs(), enabled: false, sound });
    return false;
  }
  savePushPrefs({ ...getPushPrefs(), enabled: true, sound });
  await activate();
  return true;
}

export async function disablePush(): Promise<void> {
  savePushPrefs({ ...getPushPrefs(), enabled: false });
  await teardownPush();
}

export async function setPushSound(sound: boolean): Promise<void> {
  const prefs = getPushPrefs();
  savePushPrefs({ ...prefs, sound });
  // El canal y el sonido van en cada notificacion programada: se reprograman.
  if (prefs.enabled && active) await refreshProactive();
}

export async function setPushBubble(bubble: boolean): Promise<void> {
  savePushPrefs({ ...getPushPrefs(), bubble });
}

// Android decide por app si deja abrir burbujas (Ajustes > Notificaciones >
// Burbujas); la app no puede activarlo, solo llevar al usuario ahi.
export async function openBubbleSettings(): Promise<void> {
  try {
    await IntentLauncher.startActivityAsync("android.settings.APP_NOTIFICATION_BUBBLE_SETTINGS", {
      extra: { "android.provider.extra.APP_PACKAGE": "com.ase3.agentetdah" },
    });
  } catch {
    await Linking.openSettings();
  }
}

/** Primera apertura: una sola vez ofrece activar los avisos. Es el usuario quien acepta; el permiso del
 * sistema solo se pide si pulsa "Activar". La burbuja se activa en Ajustes. */
const OFFERED_KEY = "ase3_push_offered";

export async function offerPushOnce(): Promise<void> {
  if (!isPushSupported() || getJSON<boolean>(OFFERED_KEY, false) || getPushPrefs().enabled) return;
  setJSON(OFFERED_KEY, true);
  const ask = (title: string, message: string, accept: string) =>
    new Promise<boolean>((resolve) =>
      Alert.alert(
        title,
        message,
        [
          { text: "Ahora no", style: "cancel", onPress: () => resolve(false) },
          { text: accept, onPress: () => resolve(true) },
        ],
        { cancelable: true, onDismiss: () => resolve(false) },
      ),
    );

  if (!(await ask("Avisos en este telefono", "Recibe tus recordatorios y avisos del agente como notificacion. Por defecto no suenan.", "Activar"))) return;
  await enablePush(false);
}

// Android recorta en segundo plano las apps con ahorro de bateria (Xiaomi, Samsung...): los
// avisos y el seguimiento llegan tarde o nunca. La app no puede quitar la restriccion; lleva
// al usuario a la ficha de la app, donde esta "Bateria" / "Ahorro de bateria" > "Sin restricciones".
export async function openBatterySettings(): Promise<void> {
  try {
    await IntentLauncher.startActivityAsync("android.settings.APPLICATION_DETAILS_SETTINGS", {
      data: "package:com.ase3.agentetdah",
    });
  } catch {
    await Linking.openSettings();
  }
}

const BATTERY_OFFERED_KEY = "ase3_battery_offered";

/** Una sola vez, en Android: explica por que conviene "Sin restricciones" y ofrece abrir los ajustes. */
export async function offerBatteryOnce(): Promise<void> {
  if (Platform.OS !== "android" || getJSON<boolean>(BATTERY_OFFERED_KEY, false)) return;
  setJSON(BATTERY_OFFERED_KEY, true);
  const open = await new Promise<boolean>((resolve) =>
    Alert.alert(
      "Para que Oportuno funcione siempre",
      "Tu teléfono puede cerrar la app en segundo plano y tus avisos llegarían tarde. Abre Batería y elige \"Sin restricciones\" para esta app.",
      [
        { text: "Ahora no", style: "cancel", onPress: () => resolve(false) },
        { text: "Abrir ajustes", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    ),
  );
  if (open) await openBatterySettings();
}

// Cancela las notificaciones programadas y desconecta el motor (cierre de sesion o aviso
// desactivado). No cambia la preferencia: al volver a entrar, resumePush reprograma todo.
export async function teardownPush(): Promise<void> {
  active = false;
  setNotifier(null);
  if (!isPushSupported()) return;
  await unregisterBackgroundTick();
  await Notifications().cancelAllScheduledNotificationsAsync().catch(() => {});
}
