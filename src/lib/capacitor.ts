import { App as CapApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { SplashScreen } from '@capacitor/splash-screen';
import { StatusBar, Style } from '@capacitor/status-bar';

export function isNativeAndroid(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export async function initCapacitorPlugins(options?: {
  onDeepLinkJoin?: (meetingId: string) => void;
}): Promise<void> {
  if (!Capacitor.isNativePlatform()) {
    return;
  }

  try {
    await StatusBar.setOverlaysWebView({ overlay: false });
  } catch {
    // Ignore on Android 15+ edge-to-edge where overlay toggle is unsupported
  }

  try {
    await StatusBar.setStyle({ style: Style.Dark });
    await StatusBar.setBackgroundColor({ color: '#070B14' });
  } catch {
    // Ignore if platform does not support status bar coloring
  }

  try {
    await SplashScreen.hide({ fadeOutDuration: 250 });
  } catch {
    // Splash auto-hides after launchShowDuration
  }

  try {
    await CapApp.addListener('appUrlOpen', ({ url }) => {
      if (!url || !options?.onDeepLinkJoin) return;
      try {
        const parsed = new URL(url);
        const joinParam = parsed.searchParams.get('join');
        if (joinParam) {
          options.onDeepLinkJoin(joinParam);
        }
      } catch {
        // Ignore malformed deep link URLs
      }
    });
  } catch {
    // Ignore listener registration errors
  }
}

export async function requestAndroidMediaPermissionsIfNeeded(): Promise<{
  granted: boolean;
  error?: string;
}> {
  if (!isNativeAndroid()) {
    return { granted: true };
  }

  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return {
      granted: false,
      error: 'WebRTC camera/microphone APIs are unavailable in this Android WebView.',
    };
  }

  return { granted: true };
}
