import { useEffect, useState } from "react";
import { AppState, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { releaseAgent, warmUpAgent } from "./local/agent/agent";
import { initDiagnostics } from "./local/diag/init";
import { initGoogle, isGoogleConnected, syncCalendarFromGoogle } from "./local/google";
import { AuthScreen } from "./screens/AuthScreen";
import { ChatScreen } from "./screens/ChatScreen";
import { HomeScreen } from "./screens/HomeScreen";
import { getToken } from "./services/authStore";
import { isLoggedIn, setLoggedIn, subscribe } from "./services/session";
import { useAppFonts } from "./theme/useAppFonts";
import { useApplyWebTheme } from "./theme/useTheme";

// Grace period before freeing the model, so a quick app switch does not reload it.
const RELEASE_DELAY_MS = 15_000;

// Root component. Exported so front/pwa can import it directly and render
// it through react-native-web — this is the actual component-sharing
// mechanism between the two frontends.
//
// `bubble`: la app se abrio dentro de una burbuja de chat de Android
// (plugins/bubbles/BubbleActivity); ahi solo se muestra el chat.
export default function App({ bubble = false }: { bubble?: boolean }) {
  // Only the local marker counts: a leftover JWT from the old cloud app (same package, same SecureStore)
  // must not skip the welcome screen, which is where the user imports their data.
  const [loggedIn, setLoggedInState] = useState(() => isLoggedIn() || getToken() === "local");

  useApplyWebTheme();
  const fontsReady = useAppFonts();

  useEffect(() => {
    initDiagnostics();
    initGoogle();
    if (isGoogleConnected()) {
      void syncCalendarFromGoogle();
    }
    if (loggedIn) setLoggedIn(true); // sincroniza el store si habia sesion guardada
    const unsubscribe = subscribe(() => setLoggedInState(isLoggedIn()));
    return () => {
      unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The assistant model loads in the background as soon as the app opens (so the first answer is not a 20 s wait)
  // and is released a few seconds after the app goes to the background (frees ~1.4 GB of RAM and battery).
  useEffect(() => {
    if (!loggedIn) return;
    void warmUpAgent();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const sub = AppState.addEventListener("change", (state) => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (state === "active") void warmUpAgent();
      else if (state === "background") timer = setTimeout(() => void releaseAgent(), RELEASE_DELAY_MS);
    });
    return () => {
      sub.remove();
      if (timer) clearTimeout(timer);
    };
  }, [loggedIn]);

  // Sin la fuente se muestra el fondo vacio un instante, no texto que cambia.
  if (!fontsReady) return null;
  // SafeAreaProvider: en Android con navegacion de 3 botones o de gestos la app
  // dibuja bajo las barras del sistema; cada pantalla reserva su margen con esto.
  const home = bubble ? (
    <View style={{ flex: 1 }}>
      <ChatScreen active outgoing={null} showReminders />
    </View>
  ) : (
    <HomeScreen />
  );
  return <SafeAreaProvider>{loggedIn ? home : <AuthScreen />}</SafeAreaProvider>;
}
