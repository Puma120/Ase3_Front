// OpenAI function-calling tool definitions ported from
// back/agent_service/app/graph/tool_specs.py (same names, parameters, and required fields).
// Descriptions are kept concise in Spanish to minimize prompt token overhead on-device.

export interface ToolParameterProperty {
  type: "string" | "integer" | "number" | "boolean" | "array";
  description?: string;
  enum?: readonly string[];
  items?: {
    type: "string";
    enum?: readonly string[];
  };
}

export interface ToolFunctionSpec {
  name: ToolName;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, ToolParameterProperty>;
    required: readonly string[];
  };
}

export interface ToolSpec {
  type: "function";
  function: ToolFunctionSpec;
}

export type ToolName =
  | "find_free_slots"
  | "create_event"
  | "create_task"
  | "create_subtasks"
  | "get_travel_time"
  | "search_places"
  | "read_recent_emails"
  | "set_alarm"
  | "set_focus_mode"
  | "list_events"
  | "delete_event"
  | "list_tasks"
  | "complete_task"
  | "reschedule_task"
  | "get_routine_summary"
  | "create_reminder"
  | "save_routine_fact"
  | "save_sleep_schedule"
  | "finish_onboarding"
  | "list_reminders"
  | "ask_user"
  | "log_period"
  | "get_cycle_info";

export const TOOL_SPECS: readonly ToolSpec[] = [
  {
    type: "function",
    function: {
      name: "find_free_slots",
      description: "Busca huecos libres en el calendario dentro de una ventana de tiempo.",
      parameters: {
        type: "object",
        properties: {
          window_start: { type: "string", description: "ISO datetime con offset de inicio" },
          window_end: { type: "string", description: "ISO datetime con offset de fin" },
          duration_minutes: { type: "integer", description: "Duracion minima del hueco en minutos" },
        },
        required: ["window_start", "window_end", "duration_minutes"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "create_event",
      description:
        "Crea un evento en el calendario. Si se repite cada semana envia weekdays, until y timezone.",
      parameters: {
        type: "object",
        properties: {
          summary: { type: "string" },
          start: { type: "string", description: "ISO datetime con offset de inicio" },
          end: { type: "string", description: "ISO datetime con offset de fin" },
          description: { type: "string" },
          weekdays: {
            type: "array",
            items: { type: "string", enum: ["MO", "TU", "WE", "TH", "FR", "SA", "SU"] },
            description: "Dias de repeticion semanal",
          },
          until: { type: "string", description: "Fecha limite YYYY-MM-DD (solo recurrentes)" },
          timezone: { type: "string", description: "Zona IANA (solo recurrentes)" },
        },
        required: ["summary", "start", "end"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "create_task",
      description:
        "Crea una tarea con bloque en calendario. Requiere start y end; marca focus=true si exige concentracion.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string" },
          notes: { type: "string" },
          start: { type: "string", description: "ISO datetime con offset de inicio" },
          end: { type: "string", description: "ISO datetime con offset de fin" },
          focus: {
            type: "boolean",
            description: "true para estudiar/leer/trabajo profundo; false para recados/citas/ejercicio",
          },
        },
        required: ["title", "start", "end"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "create_subtasks",
      description:
        "Divide una tarea grande en subtareas pequenas dentro de una ventana start-end.",
      parameters: {
        type: "object",
        properties: {
          parent_title: { type: "string" },
          subtasks: { type: "array", items: { type: "string" } },
          start: { type: "string", description: "ISO datetime con offset de inicio" },
          end: { type: "string", description: "ISO datetime con offset de fin" },
          focus: {
            type: "boolean",
            description: "true si exige concentracion; false si es ligera",
          },
        },
        required: ["parent_title", "subtasks", "start", "end"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_travel_time",
      description: "Calcula tiempo de traslado hacia un evento y a que hora salir.",
      parameters: {
        type: "object",
        properties: {
          origin: { type: "string", description: "Direccion o coordenadas lat,lng de origen" },
          destination: { type: "string" },
          event_start: { type: "string", description: "ISO datetime con offset del evento" },
        },
        required: ["origin", "destination", "event_start"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_places",
      description: "Busca lugares reales cercanos (direccion y horarios) con Google Maps.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Que buscar, ej. 'farmacia 24 horas'" },
          lat: { type: "number", description: "Latitud del usuario" },
          lng: { type: "number", description: "Longitud del usuario" },
          at: { type: "string", description: "ISO datetime con offset de llegada planeada" },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_recent_emails",
      description: "Lee correos recientes de la bandeja de entrada para resumir o sacar pendientes.",
      parameters: {
        type: "object",
        properties: {
          max_results: { type: "integer" },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "set_alarm",
      description: "Programa una alarma nativa en el dispositivo Android.",
      parameters: {
        type: "object",
        properties: {
          time: { type: "string", description: "ISO datetime de la alarma" },
          label: { type: "string" },
        },
        required: ["time"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "set_focus_mode",
      description: "Activa o desactiva el modo No molestar en Android.",
      parameters: {
        type: "object",
        properties: {
          enabled: { type: "boolean" },
        },
        required: ["enabled"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_events",
      description: "Lista los eventos del calendario en una ventana de tiempo.",
      parameters: {
        type: "object",
        properties: {
          window_start: { type: "string", description: "ISO datetime con offset de inicio" },
          window_end: { type: "string", description: "ISO datetime con offset de fin" },
        },
        required: ["window_start", "window_end"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "delete_event",
      description:
        "Borra un evento del calendario usando su event_id (obtenido antes con list_events).",
      parameters: {
        type: "object",
        properties: {
          event_id: { type: "string", description: "id del evento o recurring_event_id" },
        },
        required: ["event_id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_tasks",
      description: "Lista las tareas pendientes del usuario.",
      parameters: {
        type: "object",
        properties: {},
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "complete_task",
      description: "Marca una tarea como completada usando el task_id de list_tasks.",
      parameters: {
        type: "object",
        properties: {
          task_id: { type: "string" },
        },
        required: ["task_id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "reschedule_task",
      description: "Cambia una tarea existente (por task_id) a una nueva ventana start-end.",
      parameters: {
        type: "object",
        properties: {
          task_id: { type: "string" },
          start: { type: "string", description: "ISO datetime con offset del nuevo inicio" },
          end: { type: "string", description: "ISO datetime con offset del nuevo fin" },
        },
        required: ["task_id", "start", "end"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_routine_summary",
      description: "Devuelve resumen de rutina: racha de dias activos y actividad de los ultimos 7 dias.",
      parameters: {
        type: "object",
        properties: {},
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "create_reminder",
      description:
        "Programa un recordatorio local. Usa in_minutes para tiempos relativos y fire_at para horas concretas.",
      parameters: {
        type: "object",
        properties: {
          message: { type: "string", description: "Texto breve del recordatorio" },
          fire_at: {
            type: "string",
            description: "ISO datetime con offset para horas concretas ('a las 6')",
          },
          in_minutes: {
            type: "number",
            description: "Minutos desde ahora para tiempos relativos ('en 20 minutos')",
          },
          title: { type: "string" },
        },
        required: ["message"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "save_routine_fact",
      description: "Guarda un dato fijo de la rutina del usuario (clases, trabajo, habitos).",
      parameters: {
        type: "object",
        properties: {
          key: { type: "string", description: "Clave corta y estable, ej. clases, gimnasio" },
          text: { type: "string", description: "Dato completo con dias y horas" },
          until: { type: "string", description: "YYYY-MM-DD si tiene vigencia" },
        },
        required: ["key", "text"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "save_sleep_schedule",
      description: "Guarda horas de despertar y dormir (formato 24h HH:MM).",
      parameters: {
        type: "object",
        properties: {
          wake_weekday: { type: "string", description: "Despertar lunes a viernes HH:MM" },
          sleep_weekday: { type: "string", description: "Dormir lunes a viernes HH:MM" },
          wake_weekend: { type: "string", description: "Despertar sabado y domingo HH:MM" },
          sleep_weekend: { type: "string", description: "Dormir sabado y domingo HH:MM" },
        },
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "finish_onboarding",
      description: "Cierra la configuracion inicial de rutina cuando ya se resumio todo.",
      parameters: {
        type: "object",
        properties: {},
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_reminders",
      description: "Lista los recordatorios pendientes ya programados.",
      parameters: {
        type: "object",
        properties: {},
        required: [],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "ask_user",
      description:
        "Pregunta corta al usuario con 2 a 4 opciones para tocar, cuando falte un dato o haya duda real. No la uses si ya tienes todo.",
      parameters: {
        type: "object",
        properties: {
          question: { type: "string", description: "Pregunta breve" },
          options: {
            type: "array",
            items: { type: "string" },
            description: "2 a 4 respuestas cortas posibles",
          },
        },
        required: ["question", "options"],
      },
    },
  },
] as const;

export const TOOL_SPEC_BY_NAME: Record<ToolName, ToolSpec> = Object.fromEntries(
  TOOL_SPECS.map((spec) => [spec.function.name, spec]),
) as Record<ToolName, ToolSpec>;
