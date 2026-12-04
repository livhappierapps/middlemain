/**
 * Build flavor flags, inlined by Expo at build time.
 *
 * EXPO_PUBLIC_DEV_UNLOCK_ALL=true is set ONLY by the `godmode` EAS profile:
 * Liv's personal, directly installed build (sideloaded APK / ad hoc IPA).
 * It unlocks every paid feature, hides ads and purchase prompts, and opens
 * AI Control with all permissions pre-checked. Production, preview and
 * development profiles never set it, so they behave exactly as before.
 */
export function isGodModeFlag(value: string | undefined): boolean {
  return value === 'true';
}

// Must reference process.env.EXPO_PUBLIC_* literally so Metro can inline it.
export const GOD_MODE: boolean = isGodModeFlag(process.env.EXPO_PUBLIC_DEV_UNLOCK_ALL);
