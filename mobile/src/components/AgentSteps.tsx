import { ActivityIndicator, Text, View } from "react-native";

import type { AgentStep } from "../local/agent/pure";
import { radius, spacing } from "../theme/tokens";
import { useStyles, useTheme } from "../theme/useTheme";
import { plainText } from "./RichText";
import { Icon } from "./Icon";

interface Props {
  steps: AgentStep[];
  /** Text of the final answer while it is being written. */
  partial?: string;
}

// Live, real progress of the agent (what it is actually doing), instead of a bare "Pensando...".
export function AgentSteps({ steps, partial }: Props) {
  const { colors } = useTheme();
  const styles = useStyles((c, t) => ({
    row: { flexDirection: "row" },
    bubble: {
      maxWidth: "85%",
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: radius.lg,
      borderBottomLeftRadius: radius.sm,
      paddingVertical: spacing.sm + 2,
      paddingHorizontal: spacing.md,
      gap: spacing.xs,
    },
    step: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
    icon: { width: 18, alignItems: "center" },
    done: { color: c.textMuted, fontSize: t.sm },
    running: { color: c.text, fontSize: t.sm, fontWeight: "700" },
    failed: { color: c.danger, fontSize: t.sm },
    partial: { color: c.text, fontSize: t.md, lineHeight: t.line(t.md), marginTop: spacing.xs },
  }));
  return (
    <View style={styles.row} accessibilityLiveRegion="polite">
      <View style={styles.bubble}>
        {steps.map((s) => (
          <View key={s.id} style={styles.step}>
            <View style={styles.icon}>
              {s.state === "running" ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : s.state === "failed" ? (
                <Icon name="alert" size={16} color={colors.danger} />
              ) : (
                <Icon name="check" size={16} color={colors.textMuted} />
              )}
            </View>
            <Text style={s.state === "running" ? styles.running : s.state === "failed" ? styles.failed : styles.done}>
              {s.label}
            </Text>
          </View>
        ))}
        {!!partial && <Text style={styles.partial}>{plainText(partial)}</Text>}
      </View>
    </View>
  );
}
