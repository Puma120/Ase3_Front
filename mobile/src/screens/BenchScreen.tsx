import { useCallback, useEffect, useRef, useState } from "react";
import { Platform, Pressable, ScrollView, Share, Text, View } from "react-native";
import { Directory, File, Paths } from "expo-file-system";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { headingLevel } from "../components/a11y";
import { Button } from "../components/Button";
import { Card, MutedText } from "../components/Card";
import { Collapsible } from "../components/Collapsible";
import { Icon } from "../components/Icon";
import { SegmentedControl } from "../components/SegmentedControl";
import {
  BENCH_PROMPTS,
  BENCH_SYSTEM_PROMPT,
  evaluateBenchCase,
  summarizeBenchRun,
  type BenchCaseEvaluation,
  type BenchSummary,
} from "../local/llm/benchPrompts";
import { llmEngine, type LoadedModelInfo } from "../local/llm/llmEngine";
import {
  deleteModel,
  formatBytes,
  getModelSpec,
  getModelStatus,
  MODEL_CATALOG,
  startModelDownload,
  type ModelDownloadHandle,
  type ModelDownloadProgress,
  type ModelFileStatus,
  type ModelId,
} from "../local/llm/modelManager";
import { TOOL_SPECS } from "../local/llm/toolSpecs";
import { contentMaxWidth, minTouchTarget, radius, spacing } from "../theme/tokens";
import { useStyles, useTheme } from "../theme/useTheme";

interface BenchScreenProps {
  onClose?: () => void;
}

export function BenchScreen({ onClose }: BenchScreenProps) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const styles = useStyles((c, t) => ({
    root: { flex: 1, backgroundColor: c.background, paddingTop: insets.top, paddingBottom: insets.bottom },
    scroll: { flex: 1 },
    content: {
      width: "100%",
      maxWidth: contentMaxWidth,
      alignSelf: "center",
      padding: spacing.md,
      gap: spacing.md,
    },
    headerRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: spacing.sm,
    },
    title: { color: c.text, fontSize: t.xl, fontWeight: "800", flex: 1 },
    closeBtn: {
      minWidth: minTouchTarget,
      minHeight: minTouchTarget,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "center",
      gap: spacing.xs,
      paddingHorizontal: spacing.sm,
      borderRadius: radius.pill,
      borderWidth: 1,
      borderColor: c.controlBorder,
    },
    closeLabel: { color: c.text, fontSize: t.sm, fontWeight: "700" },
    row: { flexDirection: "row", gap: spacing.sm, flexWrap: "wrap" },
    flexBtn: { flex: 1, minWidth: 130 },
    progressTrack: {
      height: 10,
      borderRadius: radius.pill,
      backgroundColor: c.border,
      overflow: "hidden",
    },
    progressFill: {
      height: "100%",
      borderRadius: radius.pill,
      backgroundColor: c.primary,
    },
    statusLine: { color: c.text, fontSize: t.sm, fontWeight: "600" },
    errorText: { color: c.danger, fontSize: t.sm, lineHeight: t.line(t.sm) },
    successText: { color: c.success, fontSize: t.sm, fontWeight: "600" },
    table: {
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: radius.md,
      overflow: "hidden",
    },
    tableRow: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
      borderBottomWidth: 1,
      borderBottomColor: c.border,
    },
    tableRowLast: { borderBottomWidth: 0 },
    tableKey: { color: c.textMuted, fontSize: t.sm, flex: 1 },
    tableVal: { color: c.text, fontSize: t.sm, fontWeight: "700" },
    caseItem: {
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: radius.sm,
      padding: spacing.sm,
      gap: spacing.xs,
      backgroundColor: c.surfaceRaised,
    },
    caseHeader: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: spacing.xs,
    },
    caseId: { color: c.text, fontSize: t.xs, fontWeight: "700" },
    caseMeta: { color: c.textMuted, fontSize: t.xs },
    casePrompt: { color: c.text, fontSize: t.sm },
    caseNotes: { color: c.danger, fontSize: t.xs },
    jsonPreview: {
      color: c.textMuted,
      fontSize: t.xs,
      backgroundColor: c.surfaceRaised,
      padding: spacing.sm,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: c.border,
    },
  }));

  const [selectedId, setSelectedId] = useState<ModelId>("lfm3-1.7b");
  const spec = getModelSpec(selectedId);

  const [fileStatus, setFileStatus] = useState<ModelFileStatus>(() => getModelStatus(spec));
  const [downloading, setDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<ModelDownloadProgress | null>(null);
  const downloadHandleRef = useRef<ModelDownloadHandle | null>(null);

  const [loadingModel, setLoadingModel] = useState(false);
  const [loadProgress, setLoadProgress] = useState(0);
  const [loadedInfo, setLoadedInfo] = useState<LoadedModelInfo | null>(() =>
    llmEngine.getLoadedModelInfo(),
  );

  const [runningBench, setRunningBench] = useState(false);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [currentPromptText, setCurrentPromptText] = useState("");
  const [evaluations, setEvaluations] = useState<BenchCaseEvaluation[]>([]);
  const [summary, setSummary] = useState<BenchSummary | null>(null);
  const abortBenchRef = useRef(false);

  const [errorMsg, setErrorMsg] = useState("");
  const [copyMsg, setCopyMsg] = useState("");

  const refreshFileStatus = useCallback((modelId: ModelId) => {
    try {
      setFileStatus(getModelStatus(getModelSpec(modelId)));
    } catch {
      setFileStatus({ downloaded: false, hasResumeState: false, sizeBytes: 0, uri: "" });
    }
  }, []);

  useEffect(() => {
    refreshFileStatus(selectedId);
    setErrorMsg("");
  }, [selectedId, refreshFileStatus]);

  function handleSelectModel(next: ModelId) {
    if (downloading || runningBench || loadingModel) return;
    setSelectedId(next);
  }

  async function handleDownload() {
    if (downloading) return;
    setErrorMsg("");
    setDownloading(true);
    setDownloadProgress({ bytesWritten: 0, totalBytes: 0, progress: 0 });
    try {
      const handle = startModelDownload(spec, (p) => setDownloadProgress(p));
      downloadHandleRef.current = handle;
      const uri = await handle.promise;
      if (uri) {
        setDownloadProgress(null);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Error al descargar el modelo.");
    } finally {
      downloadHandleRef.current = null;
      setDownloading(false);
      refreshFileStatus(selectedId);
    }
  }

  async function handlePauseDownload() {
    if (!downloadHandleRef.current) return;
    try {
      await downloadHandleRef.current.pause();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "No se pudo pausar la descarga.");
    } finally {
      refreshFileStatus(selectedId);
    }
  }

  function handleCancelDownload() {
    if (!downloadHandleRef.current) return;
    downloadHandleRef.current.cancel();
    downloadHandleRef.current = null;
    setDownloading(false);
    setDownloadProgress(null);
    refreshFileStatus(selectedId);
  }

  function handleDeleteModel() {
    if (downloading || runningBench || loadingModel) return;
    setErrorMsg("");
    try {
      if (loadedInfo?.modelPath === fileStatus.uri) {
        void llmEngine.unload().then(() => setLoadedInfo(null));
      }
      deleteModel(spec);
      refreshFileStatus(selectedId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "No se pudo borrar el modelo.");
    }
  }

  async function handleLoadModel() {
    if (loadingModel || runningBench || !fileStatus.downloaded) return;
    setErrorMsg("");
    setLoadingModel(true);
    setLoadProgress(0);
    try {
      const info = await llmEngine.load(fileStatus.uri, {
        nCtx: 4096,
        nBatch: 512,
        nGpuLayers: 0,
        stateCacheBudgetMb: 160,
        onProgress: (p) => setLoadProgress(p),
      });
      setLoadedInfo(info);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Error al cargar el modelo en memoria.");
      setLoadedInfo(null);
    } finally {
      setLoadingModel(false);
    }
  }

  async function handleUnloadModel() {
    if (loadingModel || runningBench) return;
    setErrorMsg("");
    try {
      await llmEngine.unload();
      setLoadedInfo(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Error al liberar el modelo.");
    }
  }

  async function handleRunBenchmark() {
    if (!llmEngine.isLoaded() || runningBench) return;
    setErrorMsg("");
    setCopyMsg("");
    setRunningBench(true);
    setEvaluations([]);
    setSummary(null);
    abortBenchRef.current = false;

    const wallStart = Date.now();
    const collected: BenchCaseEvaluation[] = [];

    try {
      await llmEngine.clearCache(false);

      for (let i = 0; i < BENCH_PROMPTS.length; i++) {
        if (abortBenchRef.current) break;
        const item = BENCH_PROMPTS[i];
        setCurrentIndex(i + 1);
        setCurrentPromptText(item.prompt);

        const result = await llmEngine.chat(
          [
            { role: "system", content: BENCH_SYSTEM_PROMPT },
            { role: "user", content: item.prompt },
          ],
          {
            tools: TOOL_SPECS,
            toolChoice: "auto",
            maxTokens: 256,
            temperature: 0.1,
            thinking: false,
            cachePrompt: true,
          },
        );

        const evalItem = evaluateBenchCase(item, result);
        collected.push(evalItem);
        setEvaluations([...collected]);
      }

      const wallMs = Date.now() - wallStart;
      setSummary(summarizeBenchRun(spec.id, spec.label, llmEngine.getLoadedModelInfo(), collected, wallMs));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Error durante la bateria de prompts.");
      if (collected.length > 0) {
        const wallMs = Date.now() - wallStart;
        setSummary(
          summarizeBenchRun(spec.id, spec.label, llmEngine.getLoadedModelInfo(), collected, wallMs),
        );
      }
    } finally {
      setRunningBench(false);
      setCurrentPromptText("");
    }
  }

  function handleStopBenchmark() {
    abortBenchRef.current = true;
    void llmEngine.stop();
  }

  // Compact export: only the cases that did not score 100, one block each. Fits in a chat message
  // (the full JSON gets truncated when pasted).
  async function handleShareFailures() {
    if (!summary) return;
    setCopyMsg("");
    const failed = evaluations.filter((e) => e.score < 100);
    const lines = [
      `Fallos ${failed.length}/${evaluations.length} - tool ${summary.toolAccuracyPct}% json ${summary.jsonValidPct}% args ${summary.argsValidPct}% (${summary.modelId})`,
      ...failed.map(
        (e) =>
          `[${e.id}] score=${e.score} esperado=${e.expectedTools.join("|")} real=${e.actualTool ?? "ninguna"}\n  prompt: ${e.prompt}\n  args: ${e.rawArgs || e.contentPreview}\n  nota: ${e.notes}`,
      ),
    ];
    try {
      await Share.share({ title: "Fallos del benchmark", message: lines.join("\n") });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "No se pudo compartir.");
    }
  }

  async function handleCopyReport() {
    if (!summary) return;
    setCopyMsg("");
    const json = JSON.stringify(summary, null, 2);

    // Save a copy on disk so the developer can also pull it via adb if needed.
    let savedPath = "";
    try {
      const dir = new Directory(Paths.document, "bench-reports");
      if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
      const ts = summary.timestampIso.replace(/[:.]/g, "-");
      const outFile = new File(dir, `bench-${summary.modelId}-${ts}.json`);
      outFile.write(json);
      savedPath = outFile.uri;
    } catch {
      // Saving to disk is best-effort.
    }

    try {
      if (Platform.OS === "web" && typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(json);
        setCopyMsg("Reporte JSON copiado al portapapeles.");
        return;
      }
      await Share.share({
        title: `Benchmark ${summary.modelId}`,
        message: json,
      });
      setCopyMsg(
        savedPath
          ? `Reporte compartido y guardado en ${savedPath}`
          : "Reporte JSON abierto para compartir/copiar.",
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "No se pudo compartir el reporte JSON.");
    }
  }

  const isSelectedLoaded = loadedInfo !== null && loadedInfo.modelPath === fileStatus.uri;
  const pctDownload = downloadProgress ? Math.round(downloadProgress.progress * 100) : 0;

  return (
    <View style={styles.root}>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
        <View style={styles.headerRow}>
          <Text accessibilityRole="header" {...headingLevel(1)} style={styles.title}>
            Benchmark LLM local
          </Text>
          {onClose && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Cerrar benchmark"
              onPress={onClose}
              style={styles.closeBtn}
            >
              <Icon name="undo" size={16} color={colors.text} />
              <Text style={styles.closeLabel}>Cerrar</Text>
            </Pressable>
          )}
        </View>

        {!!errorMsg && (
          <Text accessibilityRole="alert" style={styles.errorText}>
            {errorMsg}
          </Text>
        )}

        <Card title="1. Modelo GGUF" icon="sliders">
          <SegmentedControl<ModelId>
            label="Seleccionar modelo"
            hint={`${spec.repo} / ${spec.filename} (${spec.approxSizeLabel})`}
            value={selectedId}
            options={MODEL_CATALOG.map((m) => ({ value: m.id, label: m.shortLabel }))}
            onChange={handleSelectModel}
          />

          <Text style={styles.statusLine}>
            Estado:{" "}
            {fileStatus.downloaded
              ? `Descargado (${formatBytes(fileStatus.sizeBytes)})`
              : fileStatus.hasResumeState
                ? `Descarga pausada (${formatBytes(fileStatus.sizeBytes)})`
                : "No descargado"}
          </Text>

          {downloading && downloadProgress && (
            <>
              <View style={styles.progressTrack}>
                <View style={[styles.progressFill, { width: `${pctDownload}%` }]} />
              </View>
              <MutedText>
                {pctDownload}% ({formatBytes(downloadProgress.bytesWritten)}
                {downloadProgress.totalBytes > 0
                  ? ` / ${formatBytes(downloadProgress.totalBytes)}`
                  : ""}
                )
              </MutedText>
            </>
          )}

          <View style={styles.row}>
            {!downloading ? (
              <View style={styles.flexBtn}>
                <Button
                  variant={fileStatus.downloaded ? "secondary" : "primary"}
                  icon="refresh"
                  label={
                    fileStatus.hasResumeState
                      ? "Reanudar descarga"
                      : fileStatus.downloaded
                        ? "Volver a descargar"
                        : "Descargar GGUF"
                  }
                  onPress={() => void handleDownload()}
                  disabled={loadingModel || runningBench}
                />
              </View>
            ) : (
              <>
                <View style={styles.flexBtn}>
                  <Button
                    variant="secondary"
                    icon="clock"
                    label="Pausar"
                    onPress={() => void handlePauseDownload()}
                  />
                </View>
                <View style={styles.flexBtn}>
                  <Button
                    variant="secondary"
                    icon="minus"
                    label="Cancelar"
                    onPress={handleCancelDownload}
                  />
                </View>
              </>
            )}

            {!downloading && (fileStatus.downloaded || fileStatus.hasResumeState) && (
              <View style={styles.flexBtn}>
                <Button
                  variant="secondary"
                  icon="minus"
                  label="Borrar archivo"
                  onPress={handleDeleteModel}
                  disabled={loadingModel || runningBench}
                />
              </View>
            )}
          </View>
        </Card>

        <Card title="2. Motor llama.rn" icon="zap">
          <Text style={styles.statusLine}>
            {loadedInfo
              ? `Cargado: ${loadedInfo.desc} (${formatBytes(loadedInfo.sizeBytes)})`
              : "Ningun modelo cargado en memoria"}
          </Text>
          {loadedInfo && (
            <MutedText>
              {`Hybrid: ${loadedInfo.isHybrid ? "si" : "no"} | Jinja: ${
                loadedInfo.jinjaSupported ? "si" : "no"
              } | Tools: ${loadedInfo.toolsSupported ? "si" : "no"} | GPU: ${
                loadedInfo.gpu ? "si" : `no (${loadedInfo.reasonNoGPU || "CPU"})`
              }`}
            </MutedText>
          )}
          {loadingModel && (
            <MutedText>{`Cargando modelo en memoria... ${Math.round(loadProgress * 100)}%`}</MutedText>
          )}
          <View style={styles.row}>
            <View style={styles.flexBtn}>
              <Button
                variant={isSelectedLoaded ? "secondary" : "primary"}
                icon="play"
                label={isSelectedLoaded ? "Recargar modelo" : "Cargar modelo"}
                loading={loadingModel}
                loadingLabel="Cargando..."
                onPress={() => void handleLoadModel()}
                disabled={!fileStatus.downloaded || runningBench || downloading}
              />
            </View>
            {loadedInfo && (
              <View style={styles.flexBtn}>
                <Button
                  variant="secondary"
                  icon="minus"
                  label="Descargar de RAM"
                  onPress={() => void handleUnloadModel()}
                  disabled={loadingModel || runningBench}
                />
              </View>
            )}
          </View>
        </Card>

        <Card title={`3. Bateria (${BENCH_PROMPTS.length} prompts)`} icon="checkCircle">
          <MutedText>
            Ejecuta los {BENCH_PROMPTS.length} prompts en espanol con las {TOOL_SPECS.length} tools
            y thinking desactivado (n_ctx 4096).
          </MutedText>

          {runningBench && (
            <>
              <View style={styles.progressTrack}>
                <View
                  style={[
                    styles.progressFill,
                    { width: `${Math.round((currentIndex / BENCH_PROMPTS.length) * 100)}%` },
                  ]}
                />
              </View>
              <Text style={styles.statusLine}>
                {`Prompt ${currentIndex} / ${BENCH_PROMPTS.length}`}
              </Text>
              {!!currentPromptText && <MutedText>{currentPromptText}</MutedText>}
            </>
          )}

          <View style={styles.row}>
            {!runningBench ? (
              <View style={styles.flexBtn}>
                <Button
                  variant="primary"
                  icon="play"
                  label="Correr bateria"
                  onPress={() => void handleRunBenchmark()}
                  disabled={!loadedInfo || loadingModel || downloading}
                />
              </View>
            ) : (
              <View style={styles.flexBtn}>
                <Button
                  variant="secondary"
                  icon="alert"
                  label="Detener bateria"
                  onPress={handleStopBenchmark}
                />
              </View>
            )}
          </View>

          {summary && (
            <>
              <View style={styles.table}>
                {[
                  ["Prompts completados", `${summary.completedPrompts} / ${summary.totalPrompts}`],
                  ["% Tool correcta", `${summary.toolAccuracyPct}%`],
                  ["% JSON valido", `${summary.jsonValidPct}%`],
                  ["% Args validos", `${summary.argsValidPct}%`],
                  ["Falsos positivos (no_tool)", `${summary.noToolFalsePositiveRatePct}%`],
                  ["TTFT medio", `${summary.avgTtftMs} ms`],
                  ["Decode medio", `${summary.avgDecodeTokPerSec} tok/s`],
                  ["Prefill medio", `${summary.avgPrefillTokPerSec} tok/s`],
                  ["Tiempo total", `${summary.totalTimeSec} s`],
                  ["Tamano modelo (GGUF)", `${summary.modelSizeMb} MB`],
                ].map(([label, value], idx, arr) => (
                  <View
                    key={label}
                    style={[styles.tableRow, idx === arr.length - 1 && styles.tableRowLast]}
                  >
                    <Text style={styles.tableKey}>{label}</Text>
                    <Text style={styles.tableVal}>{value}</Text>
                  </View>
                ))}
              </View>

              <Button
                variant="secondary"
                icon="send"
                label="Copiar / compartir reporte JSON"
                onPress={() => void handleCopyReport()}
              />
              <Button
                variant="secondary"
                icon="send"
                label="Compartir solo fallos (corto)"
                onPress={() => void handleShareFailures()}
              />
              {!!copyMsg && <Text style={styles.successText}>{copyMsg}</Text>}
            </>
          )}
        </Card>

        {evaluations.length > 0 && (
          <Collapsible
            title={`Detalle por prompt (${evaluations.length})`}
            icon="sliders"
            storageKey="bench_cases"
          >
            {evaluations.map((ev) => (
              <View key={ev.id} style={styles.caseItem}>
                <View style={styles.caseHeader}>
                  <Text style={styles.caseId}>
                    {`${ev.id} [${ev.score === 100 ? "OK" : ev.score === 50 ? "PARCIAL" : "FALLO"}]`}
                  </Text>
                  <Text style={styles.caseMeta}>
                    {`TTFT ${ev.ttftMs} ms | ${ev.decodeTokPerSec} tok/s`}
                  </Text>
                </View>
                <Text style={styles.casePrompt}>{ev.prompt}</Text>
                <Text style={styles.caseMeta}>
                  {`Esperada: ${ev.expectedTools.map((t) => t ?? "ninguna").join(" | ")} -> Real: ${
                    ev.actualTool ?? "ninguna"
                  }`}
                </Text>
                {!!ev.notes && <Text style={styles.caseNotes}>{ev.notes}</Text>}
              </View>
            ))}
          </Collapsible>
        )}

        {summary && (
          <Collapsible title="Vista previa JSON" icon="sliders" storageKey="bench_json">
            <Text selectable style={styles.jsonPreview}>
              {JSON.stringify(summary, null, 2)}
            </Text>
          </Collapsible>
        )}
      </ScrollView>
    </View>
  );
}
