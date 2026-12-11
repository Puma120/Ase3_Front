import { useEffect, useState } from "react";
import { Text, View } from "react-native";

import { formatBytes } from "../local/llm/modelManager";
import { getSetupState, pauseSetup, startSetup, subscribeSetup } from "../local/llm/modelSetup";
import { radius, spacing } from "../theme/tokens";
import { useStyles } from "../theme/useTheme";
import { Button } from "./Button";

interface Props {
  /** Called once both models are on the device. */
  onReady: () => void;
}

// First-run download of the on-device assistant (chat model + memory model). Resumable.
export function ModelSetupCard({ onReady }: Props) {
  const styles = useStyles((c, t) => ({
    card: {
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: c.border,
      padding: spacing.md,
      gap: spacing.sm,
    },
    title: { color: c.text, fontSize: t.md, fontWeight: "800" },
    body: { color: c.textMuted, fontSize: t.sm, lineHeight: t.line(t.sm) },
    error: { color: c.danger, fontSize: t.sm, lineHeight: t.line(t.sm) },
    track: { height: 8, borderRadius: 4, backgroundColor: c.border, overflow: "hidden" },
    bar: { height: 8, backgroundColor: c.primary },
  }));
  const [state, setState] = useState(getSetupState);

  useEffect(() => subscribeSetup(setState), []);
  useEffect(() => {
    if (state.phase === "ready") onReady();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.phase]);

  const downloading = state.phase === "downloading";
  const pct = Math.round(state.progress * 100);
  return (
    <View style={styles.card}>
      <Text style={styles.title}>Descarga el asistente</Text>
      <Text style={styles.body}>
        Oportuno funciona dentro de tu teléfono, sin internet ni cuenta. Se descarga una sola vez (
        {formatBytes(1049615680 + 333590944)}); usa Wi-Fi.
      </Text>
      {downloading && (
        <>
          <View style={styles.track}>
            <View style={[styles.bar, { width: `${pct}%` }]} />
          </View>
          <Text style={styles.body}>
            {state.current}: {pct}%
          </Text>
        </>
      )}
      {state.phase === "error" && !!state.error && <Text style={styles.error}>{state.error}</Text>}
      {downloading ? (
        <Button variant="secondary" label="Pausar" onPress={() => void pauseSetup()} />
      ) : (
        <Button
          label={state.phase === "paused" || state.phase === "error" ? "Reanudar descarga" : "Descargar"}
          onPress={() => void startSetup()}
        />
      )}
    </View>
  );
}
