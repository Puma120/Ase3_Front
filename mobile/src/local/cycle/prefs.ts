// Cycle tracking is opt-in and off by default.
import { getItem, setItem } from "../../services/localStore";

const KEY = "cycle_enabled";

export const isCycleEnabled = (): boolean => getItem(KEY) === "1";
export const setCycleEnabled = (on: boolean): void => setItem(KEY, on ? "1" : "0");
