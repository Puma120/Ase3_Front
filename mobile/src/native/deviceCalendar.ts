// Web: there is no device calendar.
import type { AgendaItem } from "../local/services/agendaPure";

export const isDeviceCalendarAvailable = (): boolean => false;
export const hasDeviceCalendarPermission = async (): Promise<boolean> => false;
export const requestDeviceCalendarPermission = async (): Promise<boolean> => false;
export const listDeviceEvents = async (_from: Date, _to: Date): Promise<AgendaItem[]> => [];
