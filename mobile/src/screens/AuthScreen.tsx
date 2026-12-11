import { useState } from "react";
import { KeyboardAvoidingView, ScrollView, Text, View } from "react-native";

import { headingLevel } from "../components/a11y";
import { Button } from "../components/Button";
import { Mascot } from "../components/Mascot";
import { ScreenContainer } from "../components/ScreenContainer";
import { TextField } from "../components/TextField";
import { settingsRepo } from "../local/db";
import { applyImport, parseImportFile, previewImport } from "../local/import";
import { refreshProactive } from "../native/push";
import { setToken } from "../services/authStore";
import { setLoggedIn } from "../services/session";
import { radius, spacing } from "../theme/tokens";
import { useStyles } from "../theme/useTheme";

// First-run screen of the local app: no accounts. The user either imports the
// ase3-local-import file they were given or just types a name and starts.
// "Logged in" is a local marker (a stored flag), not a credential.
export function AuthScreen() {
  const styles = useStyles((c, t) => ({
    mark: {
      alignSelf: "flex-start",
      backgroundColor: c.highlight,
      borderRadius: radius.pill,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
      marginBottom: spacing.md,
    },
    markText: { color: c.onHighlight, fontSize: t.sm, fontWeight: "800" },
    title: { color: c.text, fontSize: t.xxl, fontWeight: "800" },
    hero: {
      flexDirection: "row",
      alignItems: "flex-end",
      justifyContent: "space-between",
    },
    rule: {
      height: 4,
      width: 56,
      borderRadius: 2,
      backgroundColor: c.highlight,
      marginVertical: spacing.md,
    },
    subtitle: { color: c.textMuted, fontSize: t.md, lineHeight: t.line(t.md) },
    error: { color: c.danger, fontSize: t.sm, lineHeight: t.line(t.sm) },
  }));
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [fullName, setFullName] = useState("");
  const [importing, setImporting] = useState(false);

  function enter() {
    setToken("local");
    setLoggedIn(true);
  }

  async function handleStart() {
    setError("");
    if (!fullName.trim()) {
      setError("Escribe tu nombre para continuar.");
      return;
    }
    try {
      await settingsRepo.setUserIdentity({ full_name: fullName.trim() });
      enter();
    } catch {
      setError("No se pudo guardar tu perfil. Inténtalo otra vez.");
    }
  }

  async function handleImport() {
    setError("");
    setNotice("");
    setImporting(true);
    try {
      const DocumentPicker = await import("expo-document-picker");
      const picked = await DocumentPicker.getDocumentAsync({
        type: ["application/json", "text/plain", "*/*"],
        copyToCacheDirectory: true,
      });
      if (picked.canceled || !picked.assets?.[0]) return;
      const { File } = await import("expo-file-system");
      const text = await new File(picked.assets[0].uri).text();
      const doc = parseImportFile(text);
      const result = await applyImport(doc);
      void refreshProactive();
      const p = previewImport(doc);
      setNotice(
        `Datos importados: ${p.factsActive} datos de perfil, ${p.tasksActive} tareas y ${result.scheduledReminders.length} recordatorios.`,
      );
      enter();
    } catch {
      setError("No se pudo importar el archivo. Revisa que sea el que te enviaron.");
    } finally {
      setImporting(false);
    }
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
      <ScrollView
        contentContainerStyle={{ flexGrow: 1 }}
        keyboardShouldPersistTaps="handled"
      >
        <ScreenContainer center>
          <View style={styles.hero}>
            <View style={styles.mark}>
              <Text style={styles.markText}>Tu día, paso a paso</Text>
            </View>
            <Mascot mood="happy" size={88} />
          </View>
          <Text
            accessibilityRole="header"
            {...headingLevel(1)}
            style={styles.title}
          >
            Oportuno
          </Text>
          <View style={styles.rule} />
          <Text style={styles.subtitle}>
            Tus datos viven solo en este teléfono. Importa tu archivo o empieza desde cero.
          </Text>

          <ScreenContainer.Spacer size="lg" />

          {!!error && (
            <>
              <Text accessibilityRole="alert" style={styles.error}>
                {error}
              </Text>
              <ScreenContainer.Spacer size="sm" />
            </>
          )}
          {!!notice && (
            <>
              <Text accessibilityRole="alert" style={styles.subtitle}>
                {notice}
              </Text>
              <ScreenContainer.Spacer size="sm" />
            </>
          )}

          <Button
            label="Importar mis datos"
            loadingLabel="Importando…"
            onPress={handleImport}
            loading={importing}
          />

          <ScreenContainer.Spacer size="lg" />
          <Text style={styles.subtitle}>O empieza desde cero</Text>
          <ScreenContainer.Spacer size="sm" />
          <TextField
            label="Nombre"
            value={fullName}
            onChangeText={setFullName}
            autoComplete="name"
            textContentType="name"
            onSubmitEditing={handleStart}
          />
          <ScreenContainer.Spacer size="md" />
          <Button label="Empezar" variant="secondary" onPress={handleStart} />
        </ScreenContainer>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
