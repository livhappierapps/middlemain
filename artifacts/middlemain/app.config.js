/**
 * Wraps app.json. Without EXPO_PUBLIC_DEV_UNLOCK_ALL=true this returns the
 * app.json config unchanged, so production builds are identical to before.
 *
 * With the flag (only the `godmode` EAS profile sets it), this is Liv's
 * personal god mode build, installed directly (sideloaded APK / ad hoc IPA):
 *   - display name "Middlemain Dev"
 *   - iOS bundle id and Android package = production id + ".dev", so it sits
 *     beside the store app on both phones
 */
module.exports = ({ config }) => {
  if (process.env.EXPO_PUBLIC_DEV_UNLOCK_ALL !== 'true') return config;
  return {
    ...config,
    name: 'Middlemain Dev',
    ios: { ...config.ios, bundleIdentifier: `${config.ios.bundleIdentifier}.dev` },
    android: { ...config.android, package: `${config.android.package}.dev` },
  };
};
