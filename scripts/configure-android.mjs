import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const rootDir = process.cwd();
const androidDir = path.join(rootDir, 'android');

if (!fs.existsSync(androidDir)) {
  console.error('android/ directory does not exist. Run "npx cap add android" first.');
  process.exit(1);
}

// ==================== PURE NODE PNG ENCODER ====================
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(width, height, pixelFn) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (width * 4 + 1);
    raw[rowStart] = 0; // filter: None
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixelFn(x, y, width, height);
      const offset = rowStart + 1 + x * 4;
      raw[offset] = r;
      raw[offset + 1] = g;
      raw[offset + 2] = b;
      raw[offset + 3] = a;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function sdRoundedRect(px, py, cx, cy, hw, hh, r) {
  const dx = Math.abs(px - cx) - hw + r;
  const dy = Math.abs(py - cy) - hh + r;
  const ox = Math.max(dx, 0);
  const oy = Math.max(dy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(dx, dy), 0) - r;
}

function mixColor(bg, fg, alpha) {
  const t = Math.max(0, Math.min(1, alpha));
  return [
    Math.round(bg[0] * (1 - t) + fg[0] * t),
    Math.round(bg[1] * (1 - t) + fg[1] * t),
    Math.round(bg[2] * (1 - t) + fg[2] * t),
    255,
  ];
}

function drawZoomxEmblemPixel(nx, ny, { transparentBg = false, roundMask = false, badgeScale = 1 } = {}) {
  // Normalized coordinates [-1, 1]
  const sx = nx / badgeScale;
  const sy = ny / badgeScale;

  if (roundMask && Math.hypot(nx, ny) > 0.96) {
    return [0, 0, 0, 0];
  }

  const bgNavy = [7, 11, 20, 255];
  const cardNavy = [16, 26, 48, 255];
  const blueA = [37, 99, 235, 255];
  const blueB = [59, 130, 246, 255];
  const white = [248, 250, 252, 255];

  let base = bgNavy;
  if (!transparentBg) {
    // Subtle radial highlight
    const dist = Math.min(1, Math.hypot(nx, ny));
    base = mixColor(cardNavy, bgNavy, dist * 0.85);
    if (!roundMask) {
      const outerDist = sdRoundedRect(nx, ny, 0, 0, 0.94, 0.94, 0.28);
      if (outerDist > 0.02) return [0, 0, 0, 0];
    }
  }

  // Blue rounded badge behind camera icon
  const badgeDist = sdRoundedRect(sx, sy, 0, 0, 0.56, 0.56, 0.2);
  let color = transparentBg ? [0, 0, 0, 0] : base;

  if (badgeDist < 0.02) {
    const gradT = Math.max(0, Math.min(1, (sx + sy + 1.1) / 2.2));
    const badgeColor = [
      Math.round(blueA[0] * (1 - gradT) + blueB[0] * gradT),
      Math.round(blueA[1] * (1 - gradT) + blueB[1] * gradT),
      Math.round(blueA[2] * (1 - gradT) + blueB[2] * gradT),
      255,
    ];
    if (transparentBg) {
      const edgeAlpha = badgeDist <= 0 ? 255 : Math.round(Math.max(0, 1 - badgeDist / 0.02) * 255);
      color = [badgeColor[0], badgeColor[1], badgeColor[2], edgeAlpha];
    } else {
      color = mixColor(base, badgeColor, badgeDist <= 0 ? 1 : 1 - badgeDist / 0.02);
    }
  }

  // Camera body (left rounded rectangle)
  const camDist = sdRoundedRect(sx, sy, -0.09, 0, 0.24, 0.17, 0.06);
  // Camera lens triangle/trapezoid on right side
  const inLensX = sx >= 0.14 && sx <= 0.34;
  const maxLensY = 0.07 + ((sx - 0.14) / 0.2) * 0.11;
  const inLens = inLensX && Math.abs(sy) <= maxLensY;

  if (camDist <= 0 || inLens) {
    color = white;
  }

  return color;
}

// 1. Update android/variables.gradle (minSdkVersion = 29 for Android 10+)
const variablesPath = path.join(androidDir, 'variables.gradle');
let variablesContent = fs.readFileSync(variablesPath, 'utf8');
variablesContent = variablesContent.replace(/minSdkVersion\s*=\s*\d+/, 'minSdkVersion = 29');
fs.writeFileSync(variablesPath, variablesContent, 'utf8');
console.log('Configured variables.gradle (minSdkVersion = 29 / Android 10+).');

// 2. Update AndroidManifest.xml with camera, microphone, screen sharing & network security permissions
const manifestPath = path.join(androidDir, 'app/src/main/AndroidManifest.xml');
const manifestXml = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">

    <!-- Network & Media Hardware Features (optional so all Android 10+ devices can install) -->
    <uses-feature android:name="android.hardware.camera" android:required="false" />
    <uses-feature android:name="android.hardware.camera.autofocus" android:required="false" />
    <uses-feature android:name="android.hardware.microphone" android:required="false" />

    <!-- Core Permissions: Network, Camera, Microphone, Audio Routing, Screen Share -->
    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
    <uses-permission android:name="android.permission.CAMERA" />
    <uses-permission android:name="android.permission.RECORD_AUDIO" />
    <uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" />
    <uses-permission android:name="android.permission.WAKE_LOCK" />
    <uses-permission android:name="android.permission.BLUETOOTH" android:maxSdkVersion="30" />
    <uses-permission android:name="android.permission.BLUETOOTH_CONNECT" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_CAMERA" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_MICROPHONE" />
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION" />

    <application
        android:allowBackup="true"
        android:icon="@mipmap/ic_launcher"
        android:label="@string/app_name"
        android:roundIcon="@mipmap/ic_launcher_round"
        android:supportsRtl="true"
        android:usesCleartextTraffic="false"
        android:theme="@style/AppTheme">

        <activity
            android:configChanges="orientation|keyboardHidden|keyboard|screenSize|locale|smallestScreenSize|screenLayout|uiMode|navigation|density"
            android:name=".MainActivity"
            android:label="@string/title_activity_main"
            android:theme="@style/AppTheme.NoActionBarLaunch"
            android:launchMode="singleTask"
            android:exported="true">

            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>

            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="@string/custom_url_scheme" />
            </intent-filter>

        </activity>

        <provider
            android:name="androidx.core.content.FileProvider"
            android:authorities="\${applicationId}.fileprovider"
            android:exported="false"
            android:grantUriPermissions="true">
            <meta-data
                android:name="android.support.FILE_PROVIDER_PATHS"
                android:resource="@xml/file_paths" />
        </provider>
    </application>
</manifest>
`;
fs.writeFileSync(manifestPath, manifestXml, 'utf8');
console.log('Configured AndroidManifest.xml with camera, microphone, Bluetooth, and screen-sharing permissions.');

// 3. Configure MainActivity.java for WebRTC media autoplay, dark background, and runtime media permissions
const mainActivityPath = path.join(
  androidDir,
  'app/src/main/java/com/zoomx/meeting/MainActivity.java'
);
const mainActivityJava = `package com.zoomx.meeting;

import android.graphics.Color;
import android.os.Bundle;
import android.webkit.WebSettings;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (this.bridge != null && this.bridge.getWebView() != null) {
            WebView webView = this.bridge.getWebView();
            webView.setBackgroundColor(Color.parseColor("#070B14"));
            WebSettings settings = webView.getSettings();
            settings.setMediaPlaybackRequiresUserGesture(false);
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);
        }
    }
}
`;
fs.writeFileSync(mainActivityPath, mainActivityJava, 'utf8');
console.log('Configured MainActivity.java for WebRTC autoplay and dark navy theme.');

// 4. Configure colors.xml, styles.xml, and ic_launcher_background.xml
const valuesDir = path.join(androidDir, 'app/src/main/res/values');
fs.writeFileSync(
  path.join(valuesDir, 'colors.xml'),
  `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="colorPrimary">#070B14</color>
    <color name="colorPrimaryDark">#070B14</color>
    <color name="colorAccent">#2563EB</color>
</resources>
`,
  'utf8'
);

fs.writeFileSync(
  path.join(valuesDir, 'ic_launcher_background.xml'),
  `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">#070B14</color>
</resources>
`,
  'utf8'
);

fs.writeFileSync(
  path.join(valuesDir, 'styles.xml'),
  `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="AppTheme" parent="Theme.AppCompat.DayNight.NoActionBar">
        <item name="colorPrimary">@color/colorPrimary</item>
        <item name="colorPrimaryDark">@color/colorPrimaryDark</item>
        <item name="colorAccent">@color/colorAccent</item>
        <item name="android:statusBarColor">@color/colorPrimaryDark</item>
        <item name="android:navigationBarColor">@color/colorPrimaryDark</item>
        <item name="android:windowLightStatusBar">false</item>
        <item name="android:windowBackground">@color/colorPrimary</item>
    </style>

    <style name="AppTheme.NoActionBar" parent="Theme.AppCompat.DayNight.NoActionBar">
        <item name="windowActionBar">false</item>
        <item name="windowNoTitle">true</item>
        <item name="android:background">@null</item>
        <item name="android:statusBarColor">@color/colorPrimaryDark</item>
        <item name="android:navigationBarColor">@color/colorPrimaryDark</item>
        <item name="android:windowLightStatusBar">false</item>
    </style>

    <style name="AppTheme.NoActionBarLaunch" parent="Theme.SplashScreen">
        <item name="android:background">@drawable/splash</item>
        <item name="windowSplashScreenBackground">@color/colorPrimary</item>
        <item name="windowSplashScreenAnimatedIcon">@mipmap/ic_launcher_foreground</item>
        <item name="postSplashScreenTheme">@style/AppTheme.NoActionBar</item>
    </style>
</resources>
`,
  'utf8'
);
console.log('Configured colors.xml and styles.xml for dark navy status bar & Android 12+ splash screen.');

// 5. Generate ZOOMX MEETING app icons & splash PNGs across all Android densities
const resDir = path.join(androidDir, 'app/src/main/res');

const iconSizes = {
  mdpi: 48,
  hdpi: 72,
  xhdpi: 96,
  xxhdpi: 144,
  xxxhdpi: 192,
};

const fgSizes = {
  mdpi: 108,
  hdpi: 162,
  xhdpi: 216,
  xxhdpi: 324,
  xxxhdpi: 432,
};

for (const [density, size] of Object.entries(iconSizes)) {
  const mipmapDir = path.join(resDir, `mipmap-${density}`);
  fs.mkdirSync(mipmapDir, { recursive: true });

  const launcherPng = encodeRgbaPng(size, size, (x, y, w, h) => {
    const nx = ((x + 0.5) / w) * 2 - 1;
    const ny = ((y + 0.5) / h) * 2 - 1;
    return drawZoomxEmblemPixel(nx, ny, { transparentBg: false, roundMask: false, badgeScale: 1 });
  });
  fs.writeFileSync(path.join(mipmapDir, 'ic_launcher.png'), launcherPng);

  const roundPng = encodeRgbaPng(size, size, (x, y, w, h) => {
    const nx = ((x + 0.5) / w) * 2 - 1;
    const ny = ((y + 0.5) / h) * 2 - 1;
    return drawZoomxEmblemPixel(nx, ny, { transparentBg: false, roundMask: true, badgeScale: 0.92 });
  });
  fs.writeFileSync(path.join(mipmapDir, 'ic_launcher_round.png'), roundPng);

  const fgSize = fgSizes[density];
  const fgPng = encodeRgbaPng(fgSize, fgSize, (x, y, w, h) => {
    const nx = ((x + 0.5) / w) * 2 - 1;
    const ny = ((y + 0.5) / h) * 2 - 1;
    return drawZoomxEmblemPixel(nx, ny, { transparentBg: true, roundMask: false, badgeScale: 0.68 });
  });
  fs.writeFileSync(path.join(mipmapDir, 'ic_launcher_foreground.png'), fgPng);
}

// Generate splash screens
const splashTargets = [
  { dir: 'drawable', w: 480, h: 480 },
  { dir: 'drawable-port-mdpi', w: 320, h: 480 },
  { dir: 'drawable-port-hdpi', w: 480, h: 800 },
  { dir: 'drawable-port-xhdpi', w: 720, h: 1280 },
  { dir: 'drawable-port-xxhdpi', w: 960, h: 1600 },
  { dir: 'drawable-port-xxxhdpi', w: 1280, h: 1920 },
  { dir: 'drawable-land-mdpi', w: 480, h: 320 },
  { dir: 'drawable-land-hdpi', w: 800, h: 480 },
  { dir: 'drawable-land-xhdpi', w: 1280, h: 720 },
  { dir: 'drawable-land-xxhdpi', w: 1600, h: 960 },
  { dir: 'drawable-land-xxxhdpi', w: 1920, h: 1280 },
];

for (const target of splashTargets) {
  const dirPath = path.join(resDir, target.dir);
  fs.mkdirSync(dirPath, { recursive: true });
  const minDim = Math.min(target.w, target.h);
  const emblemHalf = minDim * 0.24;
  const splashPng = encodeRgbaPng(target.w, target.h, (x, y, w, h) => {
    const dx = (x + 0.5 - w / 2) / emblemHalf;
    const dy = (y + 0.5 - h / 2) / emblemHalf;
    if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1) {
      const px = drawZoomxEmblemPixel(dx, dy, {
        transparentBg: true,
        roundMask: false,
        badgeScale: 0.88,
      });
      if (px[3] > 0) {
        return mixColor([7, 11, 20, 255], px, px[3] / 255);
      }
    }
    return [7, 11, 20, 255];
  });
  fs.writeFileSync(path.join(dirPath, 'splash.png'), splashPng);
}

console.log('Generated ZOOMX MEETING app icons and splash screens across all Android densities.');
