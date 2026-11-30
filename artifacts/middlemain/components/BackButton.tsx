import { Feather } from '@expo/vector-icons';
import { router } from 'expo-router';
import React from 'react';
import { TouchableOpacity } from 'react-native';
import { useTheme } from '@/context/ThemeContext';

/**
 * Back control for screens that live in the root Stack (Council, Debug, Settings).
 * These screens render their own in-page header, so this is a small inline chevron.
 * Falls back to the More tab when there is nothing to go back to (deep link / cold start).
 */
export function BackButton() {
  const { theme } = useTheme();
  return (
    <TouchableOpacity
      onPress={() => {
        if (router.canGoBack()) router.back();
        else router.replace('/(tabs)/more');
      }}
      accessibilityRole="button"
      accessibilityLabel="Back"
      hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
      style={{ paddingVertical: 4, paddingRight: 4 }}
    >
      <Feather name="chevron-left" size={24} color={theme.primary} />
    </TouchableOpacity>
  );
}
