import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Modal, Platform, Pressable, ScrollView, Share, Switch, Text, View } from "react-native";

import { headingLevel } from "../components/a11y";
import { Button } from "../components/Button";
import { Card, MutedText } from "../components/Card";
import { Collapsible } from "../components/Collapsible";
import { Icon } from "../components/Icon";
import { SaveBadge, SaveError, useSaveState } from "../components/SaveStatus";
import { SegmentedControl } from "../components/SegmentedControl";
import { Stepper } from "../components/Stepper";
import { TextField } from "../components/TextField";
import { isAppUpdateSupported, updateApp } from "../native/appUpdate";
import { ensureFocusAccess, isFocusModeSupported } from "../native/focusMode";
import {
  disableLocation,
  enableLocation,
  setChatLocation,
  isChatLocationEnabled,
  isChatLocationSupported,
  isLocationEnabled,
  isLocationSupported,
  stopLocationTracking,
} from "../native/location";
import {
  disablePush,
  enablePush,
  getPushPrefs,
  isBubbleSupported,
  isPushSupported,
  openBatterySettings,
  openBubbleSettings,
  setPushBubble,
  setPushSound,
  teardownPush,
  refreshProactive,
} from "../native/push";
import { isCycleEnabled, setCycleEnabled } from "../local/cycle/prefs";
import { releaseAgent, warmUpAgent } from "../local/agent/agent";
import { buildReport } from "../local/diag/report";
import { isCloudConfigured } from "../local/llm/cloudLlm";
import { getLangsmithPref, langsmithConfigured, setLangsmithPref } from "../local/diag/langsmith";
import { getLlmProvider, setLlmProvider } from "../local/llm/provider";
import type { LlmProvider } from "../local/llm/provider";
import { connectGoogle, disconnectGoogle, syncCalendarFromGoogle } from "../local/google";
import { collectAppInfo } from "../native/diagInfo";
import { AgentParams, getAgentParams, updateAgentParams } from "../services/agentApi";
import { getMe } from "../services/authApi";
import { setLoggedIn } from "../services/session";
import {
  getGoogleStatus,
  getSettings,
  updateSettings,
  UserSettings,
} from "../services/settingsApi";
import { useResource } from "../services/useResource";
import { setPreferences, TextSizePref, ThemePref, usePreferences } from "../theme/preferences";
import { contentMaxWidth, minTouchTarget, spacing } from "../theme/tokens";
import { useStyles, useTheme } from "../theme/useTheme";
import { BenchScreen } from "./BenchScreen";

const hourLabel = (h: number) => `${String(h % 24).padStart(2, "0")}:00`;

const deviceTimezone = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return "";
  }
})();

const SAVE_ERROR = "No se pudo guardar el cambio. Revisa tu conexión.";

type Tracker = ReturnType<typeof useSaveState>;

export function SettingsScreen({ active, onStartOnboarding }: { active: boolean; onStartOnboarding: () => void }) {
  const { colors } = useTheme();
  const prefs = usePreferences();
  const styles = useStyles((c, t) => ({
    scroll: { flex: 1, backgroundColor: c.background },
    content: {
      width: "100%",
      maxWidth: contentMaxWidth,
      alignSelf: "center",
      padding: spacing.md,
      gap: spacing.md,
    },
    title: { color: c.text, fontSize: t.xl, fontWeight: "800", paddingVertical: spacing.sm },
    row: { flexDirection: "row", alignItems: "center", gap: spacing.md, minHeight: minTouchTarget },
    rowText: { flex: 1, gap: 2 },
    rowLabel: { color: c.text, fontSize: t.md, fontWeight: "600" },
    rowHint: { color: c.textMuted, fontSize: t.sm, lineHeight: t.line(t.sm) },
    identity: { gap: 2 },
    name: { color: c.text, fontSize: t.lg, fontWeight: "700" },
    email: { color: c.textMuted, fontSize: t.sm },
    badge: {
      flexDirection: "row",
      alignItems: "center",
      gap: spacing.sm,
    },
    badgeText: { fontSize: t.sm, fontWeight: "600" },
    divider: { height: 1, backgroundColor: c.border },
    error: { color: c.danger, fontSize: t.sm, lineHeight: t.line(t.sm) },
    center: {
      flex: 1,
      alignItems: "center",
      justifyContent: "center",
      gap: spacing.sm,
      backgroundColor: c.background,
    },
  }));

  const me = useResource(getMe);
  const google = useResource(getGoogleStatus);
  const settings = useResource(getSettings);
  const agent = useResource(getAgentParams);

  const alertsSave = useSaveState();
  const workSave = useSaveState();
  const agentSave = useSaveState();

  const [timezone, setTimezone] = useState("");
  const [googleBusy, setGoogleBusy] = useState(false);
  const [updateBusy, setUpdateBusy] = useState(false);
  const [updateMsg, setUpdateMsg] = useState("");
  const [googleError, setGoogleError] = useState("");
  const [pushOn, setPushOn] = useState(() => getPushPrefs().enabled);
  const [pushSound, setPushSoundState] = useState(() => getPushPrefs().sound);
  const [pushBubble, setPushBubbleState] = useState(() => getPushPrefs().bubble);
  const [locationOn, setLocationOn] = useState(isLocationEnabled);
  const [chatLocationOn, setChatLocationOn] = useState(isChatLocationEnabled);
  const [benchUnlocked, setBenchUnlocked] = useState(false);
  const [provider, setProvider] = useState<LlmProvider>(() => getLlmProvider());
  const [langsmith, setLangsmith] = useState<boolean>(() => getLangsmithPref());
  const [showBench, setShowBench] = useState(false);
  const [cycle, setCycle] = useState(isCycleEnabled);
  const titleTapRef = useRef<{ count: number; lastAt: number }>({ count: 0, lastAt: 0 });

  function handleTitleTap() {
    const now = Date.now();
    const nextCount = now - titleTapRef.current.lastAt < 2000 ? titleTapRef.current.count + 1 : 1;
    titleTapRef.current = { count: nextCount, lastAt: now };
    if (nextCount >= 7) {
      titleTapRef.current = { count: 0, lastAt: 0 };
      setBenchUnlocked(true);
      setShowBench(true);
    }
  }

  useEffect(() => {
    if (settings.data) setTimezone(settings.data.timezone);
  }, [settings.data]);

  // Al entrar a Ajustes se comprueba de nuevo si Google sigue conectado.
  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current) google.refresh();
    wasActive.current = active;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  // Guardado automatico con update optimista: cada cambio se aplica al
  // instante y se revierte si el servidor lo rechaza (sin boton "Guardar").
  // La tarjeta muestra "Guardado" o el error con "Reintentar".
  function saveSettings(patch: Partial<UserSettings>, tracker: Tracker) {
    const prev = settings.data;
    if (!prev) return;
    settings.setData(() => ({ ...prev, ...patch }));
    void tracker.track(
      async () => {
        try {
          const saved = await updateSettings(patch);
          settings.setData(() => saved);
        } catch (err) {
          settings.setData(() => prev);
          setTimezone(prev.timezone);
          throw err;
        }
      },
      () => SAVE_ERROR,
    );
  }

  function saveAgent(patch: Partial<AgentParams>) {
    const prev = agent.data;
    if (!prev) return;
    agent.setData(() => ({ ...prev, ...patch }));
    void agentSave.track(async () => {
      try {
        const saved = await updateAgentParams(patch);
        agent.setData(() => saved);
      } catch (err) {
        agent.setData(() => prev);
        throw err;
      }
    }, SAVE_ERROR);
  }

  function togglePush(on: boolean) {
    setPushOn(on);
    void alertsSave.track(
      async () => {
        if (!on) return disablePush();
        const ok = await enablePush(pushSound).catch(() => false);
        if (!ok) {
          setPushOn(false);
          throw new Error("denied");
        }
      },
      Platform.OS === "web"
        ? "No se pudieron activar los avisos. Revisa que el navegador permita notificaciones para esta página."
        : "Android no dio permiso para los avisos. Puedes darlo en Ajustes del teléfono > Notificaciones.",
    );
  }

  function togglePushSound(sound: boolean) {
    setPushSoundState(sound);
    void alertsSave.track(() => setPushSound(sound), SAVE_ERROR);
  }

  function togglePushBubble(bubble: boolean) {
    setPushBubbleState(bubble);
    void alertsSave.track(() => setPushBubble(bubble), SAVE_ERROR);
    // Android no deja a la app activarlas: al encender se lleva al usuario a su pantalla de burbujas.
    if (bubble) void openBubbleSettings();
  }

  async function checkUpdate() {
    setUpdateBusy(true);
    setUpdateMsg("");
    setUpdateMsg(await updateApp());
    setUpdateBusy(false);
  }

  function toggleChatLocation(on: boolean) {
    setChatLocationOn(on);
    void alertsSave.track(async () => {
      if (!(await setChatLocation(on))) {
        setChatLocationOn(false);
        throw new Error("denied");
      }
    }, "Android no dio permiso para la ubicación. Puedes darlo en Ajustes del teléfono > Ubicación.");
  }

  function toggleLocation(on: boolean) {
    setLocationOn(on);
    void alertsSave.track(async () => {
      if (!on) return disableLocation();
      if (!(await enableLocation())) {
        setLocationOn(false);
        throw new Error("denied");
      }
    }, "Android no dio permiso para la ubicación. Puedes darlo en Ajustes del teléfono > Ubicación.");
  }

  function commitTimezone() {
    const value = timezone.trim();
    if (settings.data && value && value !== settings.data.timezone) {
      saveSettings({ timezone: value }, workSave);
    }
  }

  async function handleGoogle() {
    setGoogleError("");
    setGoogleBusy(true);
    try {
      const res = await connectGoogle();
      if (res.ok) {
        await syncCalendarFromGoogle();
        google.reload();
      } else {
        setGoogleError(res.error ?? "No se pudo conectar con Google. Inténtalo otra vez.");
      }
    } catch {
      setGoogleError("No se pudo conectar con Google. Inténtalo otra vez.");
    } finally {
      setGoogleBusy(false);
    }
  }

  async function handleDisconnectGoogle() {
    setGoogleError("");
    setGoogleBusy(true);
    try {
      await disconnectGoogle();
      google.reload();
    } catch {
      setGoogleError("No se pudo desconectar Google. Inténtalo otra vez.");
    } finally {
      setGoogleBusy(false);
    }
  }

  // Shares a privacy-safe diagnostic report (counts, versions, timings; never message text).
  async function handleExportLog() {
    try {
      const report = await buildReport(await collectAppInfo());
      await Share.share({ title: "Registro de Oportuno", message: report });
    } catch {
      // the user dismissed the share sheet or the report failed: nothing to do
    }
  }

  // Local frees nothing; Cloud frees the on-device model (~1.4 GB); back to Local preloads it again.
  function handleProvider(next: LlmProvider) {
    setLlmProvider(next);
    setProvider(next);
    if (next === "cloud") void releaseAgent();
    else void warmUpAgent();
  }

  async function handleLogout() {
    await Promise.allSettled([teardownPush(), stopLocationTracking()]);
    setLoggedIn(false);
  }

  if (settings.loading && !settings.data) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.primary} />
        <MutedText>Cargando tus ajustes…</MutedText>
      </View>
    );
  }

  const s = settings.data;
  const a = agent.data;
  const connected = google.data === true;

  function switchRow(
    label: string,
    hint: string,
    value: boolean,
    onChange: (v: boolean) => void,
  ) {
    return (
      <View style={styles.row}>
        <View style={styles.rowText}>
          <Text style={styles.rowLabel}>{label}</Text>
          <Text style={styles.rowHint}>{hint}</Text>
        </View>
        <Switch
          trackColor={{ true: colors.primary, false: colors.border }}
          thumbColor="#ffffff"
          accessibilityLabel={label}
          accessibilityHint={hint}
          value={value}
          onValueChange={onChange}
        />
      </View>
    );
  }

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
      <Pressable onPress={handleTitleTap} accessibilityRole="header">
        <Text {...headingLevel(1)} style={styles.title}>
          Ajustes
        </Text>
      </Pressable>

      {!!settings.error && (
        <>
          <Text accessibilityRole="alert" style={styles.error}>
            {settings.error}
          </Text>
          <Button variant="secondary" icon="refresh" label="Reintentar" onPress={settings.reload} />
        </>
      )}

      <Card title="Cerebro del asistente" icon="sparkles">
        <SegmentedControl<LlmProvider>
          label="¿Quién responde?"
          hint={
            provider === "cloud"
              ? "Nube: responde Gemini, más rápido y preciso. Tus mensajes y los datos que consulte (agenda, correos) se envían a Google mientras uses este modo. Calendario, tareas y recordatorios siguen guardándose en tu teléfono."
              : "Local: responde el modelo dentro de tu teléfono. Nada sale del teléfono, pero es más lento y se equivoca más."
          }
          options={[
            { value: "local", label: "Local" },
            { value: "cloud", label: "Nube" },
          ]}
          value={provider}
          onChange={handleProvider}
        />
        {provider === "cloud" && !isCloudConfigured() && (
          <MutedText>Esta versión no trae la clave de la nube: vuelve a Local.</MutedText>
        )}
        {langsmithConfigured() &&
          switchRow(
            "Enviar trazas a LangSmith",
            "Solo para depurar: envía cada conversación completa (mensajes, herramientas y resultados) al proyecto ASE3| de LangSmith. Déjalo apagado en uso normal.",
            langsmith,
            (on) => {
              setLangsmithPref(on);
              setLangsmith(on);
            },
          )}
      </Card>

      <Card title="Perfil y Google" icon="user" storageKey="settings_profile">
        <View style={styles.identity}>
          <Text style={styles.name}>{me.data?.full_name ?? "…"}</Text>
          <Text style={styles.email}>{me.data?.email ?? ""}</Text>
        </View>
        <View style={styles.divider} />
        <View style={styles.badge}>
          <Icon
            name={connected ? "checkCircle" : "link"}
            size={18}
            color={connected ? colors.success : colors.warning}
          />
          <Text style={[styles.badgeText, { color: connected ? colors.success : colors.warning }]}>
            {google.loading
              ? "Comprobando Google…"
              : connected
                ? "Google conectado: Calendar, Tasks y Gmail"
                : "Google sin conectar"}
          </Text>
        </View>
        {!connected && !google.loading && (
          <MutedText>
            Sin Google el asistente no puede leer tu agenda, tus tareas ni tu correo.
          </MutedText>
        )}
        <Button
          variant={connected ? "secondary" : "primary"}
          icon="link"
          label={connected ? "Reconectar Google" : "Conectar Google"}
          loadingLabel="Conectando…"
          onPress={handleGoogle}
          loading={googleBusy}
        />
        {connected && (
          <Button
            variant="secondary"
            icon="logout"
            label="Desconectar Google"
            onPress={handleDisconnectGoogle}
            disabled={googleBusy}
          />
        )}
        {!!googleError && (
          <Text accessibilityRole="alert" style={styles.error}>
            {googleError}
          </Text>
        )}
      </Card>

      {s && (
        <Card
          title="Avisos y enfoque"
          icon="bell"
          storageKey="settings_alerts"
          trailing={<SaveBadge state={alertsSave.state} />}
        >
          {switchRow(
            "Sugerencias del asistente",
            "El asistente te avisa cuando nota algo, por ejemplo una tarea que pospones mucho.",
            s.proactive_suggestions_enabled,
            (v) => saveSettings({ proactive_suggestions_enabled: v }, alertsSave),
          )}
          {isPushSupported() && (
            <>
              <View style={styles.divider} />
              {switchRow(
                "Avisos en este teléfono",
                "Te llegan aunque la app esté cerrada. Al activarlo, Android te pide permiso.",
                pushOn,
                togglePush,
              )}
              {Platform.OS === "android" && (
                <>
                  <MutedText>
                    Para que los avisos lleguen a tiempo, en Batería elige "Sin restricciones" para Oportuno.
                  </MutedText>
                  <Button
                    variant="secondary"
                    icon="settings"
                    label="Abrir ajustes de batería"
                    onPress={() => void openBatterySettings()}
                  />
                </>
              )}
              {pushOn &&
                switchRow(
                  "Con sonido",
                  "Apagado: los avisos aparecen sin sonar ni vibrar.",
                  pushSound,
                  togglePushSound,
                )}
              {pushOn &&
                isBubbleSupported() &&
                switchRow(
                  "Avisos en burbuja",
                  "Cada aviso aparece como una burbuja de chat flotante sobre cualquier app, con el chat del asistente dentro. Al activarlo, Android te lleva a sus ajustes para permitirlas.",
                  pushBubble,
                  togglePushBubble,
                )}
              {pushOn && isBubbleSupported() && pushBubble && (
                <>
                  <MutedText>
                    Si no aparece la burbuja, Android debe permitirlas:
                    Ajustes del teléfono, Notificaciones, Burbujas.
                  </MutedText>
                  <Button
                    variant="secondary"
                    icon="settings"
                    label="Abrir ajustes de burbujas"
                    onPress={() => void openBubbleSettings()}
                  />
                </>
              )}
              {pushOn &&
                switchRow(
                  "Horas de silencio",
                  "En estas horas los avisos no llegan al teléfono. Los ves después en Inicio.",
                  s.quiet_hours_enabled,
                  (v) => saveSettings({ quiet_hours_enabled: v }, alertsSave),
                )}
              {pushOn && s.quiet_hours_enabled && (
                <>
                  <Stepper
                    label="Silencio desde"
                    value={s.quiet_start_hour}
                    min={0}
                    max={23}
                    format={hourLabel}
                    onChange={(v) => saveSettings({ quiet_start_hour: v }, alertsSave)}
                  />
                  <Stepper
                    label="Silencio hasta"
                    value={s.quiet_end_hour}
                    min={0}
                    max={23}
                    format={hourLabel}
                    onChange={(v) => saveSettings({ quiet_end_hour: v }, alertsSave)}
                  />
                </>
              )}
            </>
          )}
          {isChatLocationSupported() &&
            switchRow(
              "Usar mi ubicación en el chat",
              "Al preguntar por lugares o trayectos, el asistente sabe dónde estás sin que se lo digas. Solo se usa al enviar un mensaje.",
              chatLocationOn,
              toggleChatLocation,
            )}
          {isLocationSupported() &&
            switchRow(
              "Avisarme a qué hora salir",
              "Usa tu ubicación para calcular el tráfico hacia tus citas. Al activarlo, Android te pide permiso.",
              locationOn,
              toggleLocation,
            )}
          {isFocusModeSupported() &&
            switchRow(
              "Modo enfoque",
              "Activa No molestar solo durante tareas que piden concentración (estudiar, hacer tarea, meditar). Android te pide darle acceso a No molestar la primera vez.",
              s.focus_mode_enabled,
              (v) => {
                if (v) ensureFocusAccess();
                saveSettings({ focus_mode_enabled: v }, alertsSave);
              },
            )}
          <SaveError state={alertsSave.state} />
        </Card>
      )}

      {s && (
        <Card
          title="Jornada y zona horaria"
          icon="globe"
          storageKey="settings_work"
          trailing={<SaveBadge state={workSave.state} />}
        >
          {deviceTimezone !== "" && deviceTimezone !== s.timezone ? (
            <Button
              variant="secondary"
              icon="refresh"
              label={`Usar la zona de este dispositivo (${deviceTimezone})`}
              onPress={() => {
                setTimezone(deviceTimezone);
                saveSettings({ timezone: deviceTimezone }, workSave);
              }}
            />
          ) : (
            <MutedText>Usas la zona horaria de este dispositivo.</MutedText>
          )}
          <TextField
            label="Escribir otra zona horaria"
            hint="Ejemplo: America/Mexico_City"
            value={timezone}
            onChangeText={setTimezone}
            autoCapitalize="none"
            autoCorrect={false}
            onBlur={commitTimezone}
            onSubmitEditing={commitTimezone}
            returnKeyType="done"
          />
          <View style={styles.divider} />
          <Stepper
            label="Inicio de jornada"
            hint="El asistente no agenda nada antes de esta hora."
            value={s.work_start_hour}
            min={0}
            max={s.work_end_hour - 1}
            format={hourLabel}
            onChange={(v) => saveSettings({ work_start_hour: v }, workSave)}
          />
          <Stepper
            label="Fin de jornada"
            hint="El asistente no agenda nada después de esta hora."
            value={s.work_end_hour}
            min={s.work_start_hour + 1}
            max={24}
            format={hourLabel}
            onChange={(v) => saveSettings({ work_end_hour: v }, workSave)}
          />
          <SaveError state={workSave.state} />
        </Card>
      )}

      <Card title="Seguimiento de ciclo" icon="moon">
        {switchRow(
          "Llevar mi ciclo menstrual",
          "Registra tu periodo en Calendario o diciéndolo en el chat. Se guarda en tu teléfono; si usas Nube, lo que escribas en el chat sí se envía a Google. Mientras esté activo no se mandan trazas a LangSmith.",
          cycle,
          (on) => {
            setCycleEnabled(on);
            setCycle(on);
            void refreshProactive();
          },
        )}
      </Card>

      <Card title="Modo aprendizaje de rutinas" icon="calendar">
        <MutedText>
          Platica con el asistente para que aprenda o actualice tu día: horarios de despertar y dormir, trabajo o
          escuela, fines de semana, ejercicio y pasatiempos. Si ya tiene tu rutina, solo te pregunta qué cambió.
        </MutedText>
        <Button variant="secondary" icon="calendar" label="Iniciar modo aprendizaje" onPress={onStartOnboarding} />
      </Card>

      <Card title="Apariencia" icon="sun" storageKey="settings_appearance">
        <SegmentedControl<ThemePref>
          label="Tema"
          hint="«Sistema» usa el mismo tema que tu teléfono o computadora."
          value={prefs.theme}
          options={[
            { value: "system", label: "Sistema" },
            { value: "light", label: "Claro" },
            { value: "dark", label: "Oscuro" },
          ]}
          onChange={(theme) => setPreferences({ theme })}
        />
        <SegmentedControl<TextSizePref>
          label="Tamaño de letra"
          hint="Cambia el tamaño del texto en toda la app."
          value={prefs.textSize}
          options={[
            { value: "normal", label: "Normal" },
            { value: "large", label: "Grande" },
            { value: "xlarge", label: "Muy grande" },
          ]}
          onChange={(textSize) => setPreferences({ textSize })}
        />
        {/* Decorativa: no aporta informacion, solo compania. */}
        <View style={styles.row}>
          <View style={styles.rowText}>
            <Text style={styles.rowLabel}>Mascota</Text>
            <Text style={styles.rowHint}>Muestra un personaje ilustrado en Inicio y en el acceso.</Text>
          </View>
          <Switch
            trackColor={{ true: colors.primary, false: colors.controlBorder }}
            thumbColor="#ffffff"
            accessibilityLabel="Mascota"
            accessibilityHint="Muestra u oculta el personaje ilustrado"
            value={prefs.mascot}
            onValueChange={(mascot) => setPreferences({ mascot })}
          />
        </View>
      </Card>

      {a && (
        <Collapsible title="Opciones avanzadas" icon="sliders" storageKey="settings_advanced">
          <Card title="Cómo responde el asistente" icon="sliders" trailing={<SaveBadge state={agentSave.state} />}>
            <Stepper
              label="Mensajes que recuerda"
              hint="Cuántos mensajes recientes del chat tiene en cuenta al responder."
              value={a.short_term_memory_window}
              min={2}
              max={50}
              step={2}
              onChange={(v) => saveAgent({ short_term_memory_window: v })}
            />
            <Stepper
              label="Recuerdos que consulta"
              hint="Cuántas conversaciones pasadas revisa antes de responder."
              value={a.rag_top_k}
              min={1}
              max={20}
              onChange={(v) => saveAgent({ rag_top_k: v })}
            />
            <Stepper
              label="Variedad de las respuestas"
              hint="Baja: respuestas más parecidas entre sí. Alta: más variadas."
              value={a.llm_temperature}
              min={0}
              max={1}
              step={0.1}
              format={(v) => v.toFixed(1)}
              onChange={(v) => saveAgent({ llm_temperature: v })}
            />
            <SaveError state={agentSave.state} />
          </Card>
        </Collapsible>
      )}

      {isAppUpdateSupported() && (
        <Card title="Actualizar la app" icon="refresh">
          <MutedText>Descarga los últimos cambios sin reinstalar. La app se reinicia sola al terminar.</MutedText>
          <Button
            variant="secondary"
            icon="refresh"
            label={updateBusy ? "Buscando..." : "Buscar actualizaciones"}
            onPress={checkUpdate}
            disabled={updateBusy}
          />
          {!!updateMsg && <MutedText>{updateMsg}</MutedText>}
        </Card>
      )}

      {(__DEV__ || benchUnlocked) && (
        <Button
          variant="secondary"
          icon="zap"
          label="Benchmark LLM local (dev)"
          onPress={() => setShowBench(true)}
        />
      )}

      <Button variant="secondary" icon="send" label="Exportar registro" onPress={handleExportLog} />

      <Button variant="secondary" icon="logout" label="Cerrar sesión" onPress={handleLogout} />

      <Modal visible={showBench} animationType="slide" onRequestClose={() => setShowBench(false)}>
        <BenchScreen onClose={() => setShowBench(false)} />
      </Modal>
    </ScrollView>
  );
}
