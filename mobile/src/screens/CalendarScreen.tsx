import { useCallback, useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

import { Button } from "../components/Button";
import { Card, MutedText } from "../components/Card";
import { Icon } from "../components/Icon";
import { Stepper } from "../components/Stepper";
import { headingLevel } from "../components/a11y";
import { isCycleEnabled } from "../local/cycle/prefs";
import { cycleMarks, dateKey, describeNext, monthGrid, monthName, phaseOn, shortDate, summarizeCycle } from "../local/cycle/pure";
import { cycleRepo, eventsRepo } from "../local/db";
import type { CyclePeriod } from "../local/db/repositories/cycleRepo";
import { syncCalendarFromGoogle } from "../local/google/calendar";
import { AgendaItem, AgendaSource, groupByDay, mergeAgenda } from "../local/services/agendaPure";
import { listEventsExpanded } from "../local/services/calendar";
import { hasDeviceCalendarPermission, isDeviceCalendarAvailable, listDeviceEvents, requestDeviceCalendarPermission } from "../native/deviceCalendar";
import { refreshProactive } from "../native/push";
import { contentMaxWidth, minTouchTarget, radius, spacing } from "../theme/tokens";
import { useStyles, useTheme } from "../theme/useTheme";

const WEEKDAYS = ["L", "M", "M", "J", "V", "S", "D"];
const SOURCE_LABEL: Record<AgendaSource, string> = { app: "Oportuno", google: "Google", phone: "Teléfono" };

async function loadOwnEvents(from: Date, to: Date): Promise<AgendaItem[]> {
  const events = await listEventsExpanded(from, to);
  return Promise.all(
    events.map(async (e) => {
      // Occurrences of a recurring event carry the date as a suffix of the base id.
      const base = await eventsRepo.getEvent(e.id.replace(/_\d{4}-\d{2}-\d{2}T[\d:.]+Z$/, ""));
      return {
        id: e.id,
        title: e.summary,
        start: e.start,
        end: e.end,
        all_day: e.all_day,
        source: base?.google_event_id ? ("google" as const) : ("app" as const),
      };
    }),
  );
}

const hour = (iso: string): string =>
  new Date(iso).toLocaleTimeString("es-MX", { hour: "numeric", minute: "2-digit" });

export function CalendarScreen({ active }: { active: boolean }) {
  const { colors } = useTheme();
  const styles = useStyles((c, t) => ({
    scroll: { flex: 1, backgroundColor: c.background },
    content: { width: "100%", maxWidth: contentMaxWidth, alignSelf: "center", padding: spacing.md, gap: spacing.md },
    title: { color: c.text, fontSize: t.xl, fontWeight: "800", paddingVertical: spacing.sm },
    monthRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
    month: { color: c.text, fontSize: t.lg, fontWeight: "800", textTransform: "capitalize" },
    arrow: { width: minTouchTarget, height: minTouchTarget, alignItems: "center", justifyContent: "center" },
    week: { flexDirection: "row" },
    weekday: { flex: 1, textAlign: "center", color: c.textMuted, fontSize: t.xs, fontWeight: "700" },
    cell: { flex: 1, minHeight: minTouchTarget, margin: 1, borderRadius: radius.md, borderWidth: 2, borderColor: "transparent", alignItems: "center", justifyContent: "center", gap: 2 },
    period: { backgroundColor: c.danger },
    predicted: { borderColor: c.danger, borderStyle: "dashed" },
    fertile: { borderColor: c.success },
    selected: { borderColor: c.text, borderStyle: "solid" },
    day: { color: c.text, fontSize: t.sm, fontWeight: "600" },
    dayOutside: { color: c.textMuted, opacity: 0.5 },
    dayToday: { fontWeight: "900", textDecorationLine: "underline" },
    dayOnPeriod: { color: c.background },
    dots: { flexDirection: "row", gap: 3, height: 5 },
    dot: { width: 5, height: 5, borderRadius: 3 },
    legend: { flexDirection: "row", flexWrap: "wrap", gap: spacing.md },
    legendItem: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
    legendMark: { width: 12, height: 12, borderRadius: 6, borderWidth: 2, borderColor: "transparent" },
    legendText: { color: c.textMuted, fontSize: t.xs },
    event: { flexDirection: "row", gap: spacing.sm, alignItems: "flex-start" },
    bar: { width: 4, alignSelf: "stretch", borderRadius: 2 },
    eventTitle: { color: c.text, fontSize: t.md, fontWeight: "600" },
    eventMeta: { color: c.textMuted, fontSize: t.sm },
    body: { color: c.text, fontSize: t.md, lineHeight: t.line(t.md) },
    phase: { color: c.text, fontSize: t.lg, fontWeight: "800" },
  }));

  const today = dateKey(new Date());
  const [selected, setSelected] = useState(today);
  const [view, setView] = useState(() => ({ year: new Date().getFullYear(), month: new Date().getMonth() }));
  const [days, setDays] = useState<Map<string, AgendaItem[]>>(new Map());
  const [periods, setPeriods] = useState<CyclePeriod[]>([]);
  const [cycleOn, setCycleOn] = useState(isCycleEnabled);
  const [phoneAllowed, setPhoneAllowed] = useState(false);
  const [error, setError] = useState("");

  const grid = monthGrid(view.year, view.month);
  const first = grid[0];
  const last = grid[grid.length - 1];

  const load = useCallback(async () => {
    try {
      const from = new Date(`${first}T00:00:00`);
      const to = new Date(`${last}T23:59:59`);
      const [own, phone, records, allowed] = await Promise.all([
        loadOwnEvents(from, to),
        listDeviceEvents(from, to),
        cycleRepo.listPeriods(),
        hasDeviceCalendarPermission(),
      ]);
      setDays(groupByDay(mergeAgenda(own, phone), first, last));
      setPeriods(records);
      setPhoneAllowed(allowed);
      setCycleOn(isCycleEnabled());
      setError("");
    } catch {
      setError("No pude cargar tu calendario.");
    }
  }, [first, last]);

  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  // Fresh Google events each time the tab opens (no-op without a connected account).
  useEffect(() => {
    if (active) void syncCalendarFromGoogle().then((r) => (r.pulled || r.deleted ? load() : undefined));
  }, [active, load]);

  const marks = cycleOn ? cycleMarks(periods, today, first, last) : new Map<string, string>();
  const summary = cycleOn ? summarizeCycle(periods, today) : null;
  const record = periods.find((p) => p.start_date === selected);
  const phase = summary ? phaseOn(summary, selected, today) : null;
  const dayItems = days.get(selected) ?? [];
  const sourceColor: Record<AgendaSource, string> = { app: colors.highlight, google: colors.warning, phone: colors.focus };

  function moveMonth(step: number) {
    const d = new Date(view.year, view.month + step, 1);
    setView({ year: d.getFullYear(), month: d.getMonth() });
    const now = new Date();
    const current = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
    setSelected(current ? today : dateKey(d));
  }

  async function changeRecords(action: () => Promise<unknown>) {
    try {
      await action();
      await load();
      await refreshProactive();
    } catch {
      setError("No pude guardar el cambio.");
    }
  }

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
      <Text {...headingLevel(1)} style={styles.title}>
        Calendario
      </Text>
      {!!error && (
        <Text accessibilityRole="alert" style={[styles.body, { color: colors.danger }]}>
          {error}
        </Text>
      )}

      <View>
        <View style={styles.monthRow}>
          <Pressable accessibilityRole="button" accessibilityLabel="Mes anterior" style={styles.arrow} onPress={() => moveMonth(-1)}>
            <Icon name="chevronLeft" size={24} color={colors.text} />
          </Pressable>
          <Text style={styles.month}>
            {monthName(view.month)} {view.year}
          </Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Mes siguiente" style={styles.arrow} onPress={() => moveMonth(1)}>
            <Icon name="chevronRight" size={24} color={colors.text} />
          </Pressable>
        </View>
        <View style={styles.week}>
          {WEEKDAYS.map((d, i) => (
            <Text key={i} style={styles.weekday}>
              {d}
            </Text>
          ))}
        </View>
        {[0, 1, 2, 3, 4, 5].map((w) => (
          <View key={w} style={styles.week}>
            {grid.slice(w * 7, w * 7 + 7).map((key) => {
              const mark = marks.get(key);
              const items = days.get(key) ?? [];
              const sources = [...new Set(items.map((i) => i.source))];
              const outside = Number(key.slice(5, 7)) - 1 !== view.month;
              const markLabel = mark === "period" ? ", periodo" : mark === "predicted" ? ", periodo estimado" : mark === "fertile" ? ", días fértiles" : "";
              return (
                <Pressable
                  key={key}
                  accessibilityRole="button"
                  accessibilityLabel={`${shortDate(key)}, ${items.length} eventos${markLabel}`}
                  aria-selected={key === selected}
                  onPress={() => setSelected(key)}
                  style={[
                    styles.cell,
                    mark === "period" && styles.period,
                    mark === "predicted" && styles.predicted,
                    mark === "fertile" && styles.fertile,
                    key === selected && styles.selected,
                  ]}
                >
                  <Text style={[styles.day, outside && styles.dayOutside, key === today && styles.dayToday, mark === "period" && styles.dayOnPeriod]}>
                    {Number(key.slice(8))}
                  </Text>
                  <View style={styles.dots}>
                    {sources.map((s) => (
                      <View key={s} style={[styles.dot, { backgroundColor: mark === "period" ? colors.background : sourceColor[s] }]} />
                    ))}
                  </View>
                </Pressable>
              );
            })}
          </View>
        ))}
      </View>

      <View style={styles.legend}>
        {(Object.keys(SOURCE_LABEL) as AgendaSource[]).map((s) => (
          <View key={s} style={styles.legendItem}>
            <View style={[styles.legendMark, { backgroundColor: sourceColor[s] }]} />
            <Text style={styles.legendText}>{SOURCE_LABEL[s]}</Text>
          </View>
        ))}
        {cycleOn && (
          <>
            <View style={styles.legendItem}>
              <View style={[styles.legendMark, styles.period]} />
              <Text style={styles.legendText}>Periodo</Text>
            </View>
            <View style={styles.legendItem}>
              <View style={[styles.legendMark, styles.predicted]} />
              <Text style={styles.legendText}>Estimado</Text>
            </View>
            <View style={styles.legendItem}>
              <View style={[styles.legendMark, styles.fertile]} />
              <Text style={styles.legendText}>Fértil</Text>
            </View>
          </>
        )}
      </View>

      <Card title={selected === today ? `Hoy, ${shortDate(selected)}` : shortDate(selected)} icon="calendar">
        {dayItems.length === 0 && <MutedText>No hay eventos este día.</MutedText>}
        {dayItems.map((item) => (
          <View key={item.id} style={styles.event}>
            <View style={[styles.bar, { backgroundColor: sourceColor[item.source] }]} />
            <View style={{ flex: 1 }}>
              <Text style={styles.eventTitle}>{item.title}</Text>
              <Text style={styles.eventMeta}>
                {item.all_day ? "Todo el día" : `${hour(item.start)} a ${hour(item.end)}`} · {SOURCE_LABEL[item.source]}
              </Text>
            </View>
          </View>
        ))}
      </Card>

      {cycleOn && (
        <Card title="Mi ciclo" icon="moon">
          {summary ? (
            <>
              {phase && (
                <View>
                  <Text style={styles.phase}>
                    {selected === today ? "Hoy: " : `${shortDate(selected)}: `}
                    {phase.name}
                  </Text>
                  <Text style={styles.body}>{phase.about}</Text>
                  <MutedText>
                    Del {shortDate(phase.start)} al {shortDate(phase.end)}
                    {selected > today ? " (estimado)" : ""}.
                  </MutedText>
                </View>
              )}
              <Text style={styles.body}>{describeNext(summary)}</Text>
              <MutedText>
                Vas en el día {summary.day_of_cycle}. Días fértiles estimados: {shortDate(summary.fertile_start)} al {shortDate(summary.fertile_end)}.
                {summary.based_on_cycles === 0
                  ? " Con un solo registro uso un ciclo de 28 días."
                  : ` Tu ciclo promedio es de ${summary.cycle_days} días.`}
              </MutedText>
            </>
          ) : (
            <MutedText>Toca en el calendario el primer día de tu último periodo y regístralo.</MutedText>
          )}
          {record ? (
            <>
              <Stepper
                label="Duración"
                value={record.length_days ?? summary?.period_days ?? 5}
                min={1}
                max={14}
                format={(n) => `${n} días`}
                onChange={(n) => void changeRecords(() => cycleRepo.savePeriod(record.start_date, n))}
              />
              <Button variant="secondary" label={`Quitar registro del ${shortDate(selected)}`} onPress={() => void changeRecords(() => cycleRepo.deletePeriod(selected))} />
            </>
          ) : selected <= today ? (
            <Button label={`Mi periodo empezó el ${shortDate(selected)}`} onPress={() => void changeRecords(() => cycleRepo.savePeriod(selected, null))} />
          ) : null}
          <MutedText>Son estimaciones. No sirven como anticonceptivo ni como diagnóstico.</MutedText>
        </Card>
      )}

      {!isDeviceCalendarAvailable() ? (
        <MutedText>Para ver también el calendario de tu teléfono, instala la versión más nueva de la app.</MutedText>
      ) : (
        !phoneAllowed && (
          <Card title="Calendario del teléfono" icon="calendar">
            <MutedText>Permite leerlo para ver aquí todos tus eventos. Oportuno no los modifica ni los envía a ningún lado.</MutedText>
            <Button
              variant="secondary"
              label="Permitir"
              onPress={() => void requestDeviceCalendarPermission().then(() => load())}
            />
          </Card>
        )
      )}
    </ScrollView>
  );
}
