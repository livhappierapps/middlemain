import { useFonts } from "expo-font";
import { Inter_400Regular } from "@expo-google-fonts/inter/400Regular";
import { Inter_500Medium } from "@expo-google-fonts/inter/500Medium";
import { Inter_600SemiBold } from "@expo-google-fonts/inter/600SemiBold";
import { Inter_700Bold } from "@expo-google-fonts/inter/700Bold";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import React, { useEffect } from "react";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { ErrorBoundary } from "@/components/ErrorBoundary";
import { AIProvider } from "@/context/AIContext";
import { AisAndEarsProvider } from "@/context/AisAndEarsContext";
import { CouncilProvider } from "@/context/CouncilContext";
import { MCPProvider } from "@/context/MCPContext";
import { NetworkProvider } from "@/context/NetworkContext";
import { PurchaseProvider } from "@/context/PurchaseContext";
import { SkillsProvider } from "@/context/SkillsContext";
import { ThemeProvider } from "@/context/ThemeContext";

SplashScreen.preventAutoHideAsync();

const queryClient = new QueryClient();

function RootLayoutNav() {
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      {/* Reached from the More tab / Home. Kept out of (tabs): hidden NativeTabs
          routes cannot be focused on the iOS Liquid Glass tab bar. */}
      <Stack.Screen name="council" options={{ headerShown: false }} />
      <Stack.Screen name="debug" options={{ headerShown: false }} />
      <Stack.Screen name="settings" options={{ headerShown: false }} />
      <Stack.Screen
        name="paywall"
        options={{ headerShown: false, presentation: "modal" }}
      />
      <Stack.Screen
        name="legal"
        options={{ headerShown: false, presentation: "modal" }}
      />
    </Stack>
  );
}

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
  });

  useEffect(() => {
    if (__DEV__ && fontError) {
      console.warn("Local font could not load", fontError.message);
    }
    if (fontsLoaded || fontError) {
      SplashScreen.hideAsync();
    }
  }, [fontsLoaded, fontError]);

  if (!fontsLoaded && !fontError) return null;

  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <ErrorBoundary>
          <QueryClientProvider client={queryClient}>
            <GestureHandlerRootView style={{ flex: 1 }}>
              <KeyboardProvider>
                <NetworkProvider>
                  <AIProvider>
                    <MCPProvider>
                      <AisAndEarsProvider>
                        <CouncilProvider>
                          <SkillsProvider>
                            <PurchaseProvider>
                              <RootLayoutNav />
                            </PurchaseProvider>
                          </SkillsProvider>
                        </CouncilProvider>
                      </AisAndEarsProvider>
                    </MCPProvider>
                  </AIProvider>
                </NetworkProvider>
              </KeyboardProvider>
            </GestureHandlerRootView>
          </QueryClientProvider>
        </ErrorBoundary>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
