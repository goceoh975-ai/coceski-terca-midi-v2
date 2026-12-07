package com.coceski.tercamidi;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.pm.PackageManager;
import android.media.midi.MidiDevice;
import android.media.midi.MidiDeviceInfo;
import android.media.midi.MidiInputPort;
import android.media.midi.MidiManager;
import android.media.midi.MidiOutputPort;
import android.media.midi.MidiReceiver;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.appcompat.app.AppCompatActivity;
import androidx.webkit.WebViewAssetLoader;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.atomic.AtomicBoolean;

public class MainActivity extends AppCompatActivity {

    private static final String FALLBACK_URL = "https://pa5x-harmony-studio.lovable.app";

    private WebView webView;
    private MidiManager midiManager;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Map<Integer, MidiDevice> openedDevices = new HashMap<>();
    private MidiOutputPort activeOutputPort = null;
    private MidiInputPort activeInputPort = null;
    private int selectedInputId = -1;
    private int selectedOutputId = -1;
    private final Object midiOutLock = new Object();
    private final ConcurrentLinkedQueue<int[]> incomingMidiQueue = new ConcurrentLinkedQueue<>();
    private final AtomicBoolean midiDrainScheduled = new AtomicBoolean(false);

    private void drainIncomingMidiQueue() {
        midiDrainScheduled.set(false);
        if (webView == null) {
            incomingMidiQueue.clear();
            return;
        }
        StringBuilder sb = new StringBuilder("[");
        int count = 0;
        int[] item;
        while (count < 128 && (item = incomingMidiQueue.poll()) != null) {
            if (count > 0) sb.append(',');
            sb.append('[').append(item[0]).append(',').append(item[1]).append(',').append(item[2]).append(']');
            count++;
        }
        sb.append(']');

        if (count > 0) {
            final String payload = sb.toString();
            webView.evaluateJavascript(
                "window.__onAndroidMidiBatch && window.__onAndroidMidiBatch(" + payload + ");",
                null
            );
        }

        if (!incomingMidiQueue.isEmpty() && midiDrainScheduled.compareAndSet(false, true)) {
            mainHandler.post(this::drainIncomingMidiQueue);
        }
    }

    private final MidiReceiver midiReceiver = new MidiReceiver() {
        private int runningStatus = 0;
        private boolean inSysEx = false;
        private int pendingDataCount = 0;
        private int pendingD1 = 0;

        @Override
        public void onSend(byte[] msg, int offset, int count, long timestamp) {
            boolean enqueued = false;

            for (int i = 0; i < count; i++) {
                int b = msg[offset + i] & 0xFF;

                // System Real-Time (MIDI Clock 0xF8, Active Sensing 0xFE, etc.):
                // Ignore cleanly at any point without disturbing runningStatus or pendingDataCount
                if (b >= 0xF8) {
                    continue;
                }

                // SysEx start/end and System Common reset runningStatus
                if (b == 0xF0) {
                    inSysEx = true;
                    runningStatus = 0;
                    pendingDataCount = 0;
                    continue;
                }
                if (b == 0xF7) {
                    inSysEx = false;
                    runningStatus = 0;
                    pendingDataCount = 0;
                    continue;
                }
                if (b >= 0xF1 && b <= 0xF6) {
                    inSysEx = false;
                    runningStatus = 0;
                    pendingDataCount = 0;
                    continue;
                }

                // Channel Voice Status byte (0x80..0xEF)
                if ((b & 0x80) != 0) {
                    inSysEx = false;
                    runningStatus = b;
                    pendingDataCount = 0;
                    continue;
                }

                if (inSysEx || runningStatus < 0x80 || runningStatus >= 0xF0) {
                    continue;
                }

                int cmd = runningStatus & 0xF0;
                // 1-data-byte messages (Program Change 0xC0, Channel Aftertouch 0xD0): ignore
                if (cmd == 0xC0 || cmd == 0xD0) {
                    pendingDataCount = 0;
                    continue;
                }

                // 2-data-byte messages (Note OFF 0x80, Note ON 0x90, Poly Aftertouch 0xA0, CC 0xB0, Pitch Bend 0xE0)
                if (pendingDataCount == 0) {
                    pendingD1 = b;
                    pendingDataCount = 1;
                } else {
                    int d1 = pendingD1;
                    int d2 = b;
                    pendingDataCount = 0;

                    // Keep ONLY Note ON (0x90), Note OFF (0x80), and CC 64 Sustain (0xB0, d1=64)
                    if (cmd == 0x90 || cmd == 0x80 || (cmd == 0xB0 && d1 == 64)) {
                        incomingMidiQueue.offer(new int[]{runningStatus, d1, d2});
                        enqueued = true;
                    }
                }
            }

            if (enqueued && midiDrainScheduled.compareAndSet(false, true)) {
                mainHandler.post(MainActivity.this::drainIncomingMidiQueue);
            }
        }
    };

    private final MidiManager.DeviceCallback deviceCallback = new MidiManager.DeviceCallback() {
        @Override
        public void onDeviceAdded(MidiDeviceInfo device) {
            notifyDevicesChanged();
        }

        @Override
        public void onDeviceRemoved(MidiDeviceInfo device) {
            openedDevices.remove(device.getId());
            if (device.getId() == selectedInputId) {
                closeOutputPort();
                selectedInputId = -1;
            }
            if (device.getId() == selectedOutputId) {
                closeInputPort();
                selectedOutputId = -1;
            }
            notifyDevicesChanged();
        }
    };

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        webView = new WebView(this);
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(true);

        final WebViewAssetLoader assetLoader = new WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
            .build();

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return assetLoader.shouldInterceptRequest(request.getUrl());
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> request.grant(request.getResources()));
            }
        });

        if (getPackageManager().hasSystemFeature(PackageManager.FEATURE_MIDI)) {
            midiManager = (MidiManager) getSystemService(Context.MIDI_SERVICE);
            if (midiManager != null) {
                midiManager.registerDeviceCallback(deviceCallback, mainHandler);
            }
        }

        webView.addJavascriptInterface(new AndroidMidiBridge(), "AndroidMidi");

        boolean hasBundledApp = false;
        try {
            String[] list = getAssets().list("public");
            if (list != null && list.length > 0) {
                hasBundledApp = true;
            }
        } catch (IOException ignored) {
        }

        if (hasBundledApp) {
            webView.loadUrl("https://appassets.androidplatform.net/assets/public/index.html");
        } else {
            webView.loadUrl(Uri.parse(FALLBACK_URL).toString());
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    private void notifyDevicesChanged() {
        mainHandler.post(() -> {
            if (webView != null) {
                webView.evaluateJavascript("window.__onAndroidMidiDevices && window.__onAndroidMidiDevices();", null);
            }
        });
    }

    private void closeOutputPort() {
        if (activeOutputPort != null) {
            try {
                activeOutputPort.disconnect(midiReceiver);
                activeOutputPort.close();
            } catch (IOException ignored) {
            }
            activeOutputPort = null;
        }
    }

    private void closeInputPort() {
        synchronized (midiOutLock) {
            if (activeInputPort != null) {
                try {
                    activeInputPort.close();
                } catch (IOException ignored) {
                }
                activeInputPort = null;
            }
        }
    }

    @SuppressWarnings("deprecation")
    private MidiDeviceInfo findDeviceById(int id) {
        if (midiManager == null) return null;
        for (MidiDeviceInfo info : midiManager.getDevices()) {
            if (info.getId() == id) return info;
        }
        return null;
    }

    private class AndroidMidiBridge {
        @JavascriptInterface
        public boolean isSupported() {
            return midiManager != null;
        }

        @JavascriptInterface
        @SuppressWarnings("deprecation")
        public String getDevicesJson() {
            JSONObject root = new JSONObject();
            JSONArray inputs = new JSONArray();
            JSONArray outputs = new JSONArray();
            try {
                if (midiManager != null) {
                    for (MidiDeviceInfo info : midiManager.getDevices()) {
                        String name = info.getProperties().getString(MidiDeviceInfo.PROPERTY_NAME);
                        if (name == null || name.isEmpty()) {
                            String product = info.getProperties().getString(MidiDeviceInfo.PROPERTY_PRODUCT);
                            name = (product != null && !product.isEmpty()) ? product : ("MIDI #" + info.getId());
                        }
                        if (info.getOutputPortCount() > 0) {
                            JSONObject obj = new JSONObject();
                            obj.put("id", String.valueOf(info.getId()));
                            obj.put("name", name);
                            inputs.put(obj);
                        }
                        if (info.getInputPortCount() > 0) {
                            JSONObject obj = new JSONObject();
                            obj.put("id", String.valueOf(info.getId()));
                            obj.put("name", name);
                            outputs.put(obj);
                        }
                    }
                }
                root.put("inputs", inputs);
                root.put("outputs", outputs);
            } catch (Exception ignored) {
            }
            return root.toString();
        }

        @JavascriptInterface
        public void selectInput(String idStr) {
            if (midiManager == null) return;
            try {
                int id = Integer.parseInt(idStr);
                selectedInputId = id;
                closeOutputPort();
                MidiDeviceInfo info = findDeviceById(id);
                if (info == null) return;
                midiManager.openDevice(info, device -> {
                    if (device != null) {
                        openedDevices.put(id, device);
                        if (selectedInputId == id) {
                            activeOutputPort = device.openOutputPort(0);
                            if (activeOutputPort != null) {
                                activeOutputPort.connect(midiReceiver);
                            }
                        }
                    }
                }, mainHandler);
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public void selectOutput(String idStr) {
            if (midiManager == null) return;
            try {
                int id = Integer.parseInt(idStr);
                selectedOutputId = id;
                closeInputPort();
                MidiDeviceInfo info = findDeviceById(id);
                if (info == null) return;
                midiManager.openDevice(info, device -> {
                    if (device != null) {
                        openedDevices.put(id, device);
                        if (selectedOutputId == id) {
                            synchronized (midiOutLock) {
                                activeInputPort = device.openInputPort(0);
                            }
                        }
                    }
                }, mainHandler);
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public void sendMidi(int status, int d1, int d2) {
            synchronized (midiOutLock) {
                if (activeInputPort == null) return;
                try {
                    int cmd = status & 0xF0;
                    byte[] buffer;
                    if (cmd == 0xC0 || cmd == 0xD0) {
                        buffer = new byte[]{(byte) status, (byte) d1};
                    } else {
                        buffer = new byte[]{(byte) status, (byte) d1, (byte) d2};
                    }
                    activeInputPort.send(buffer, 0, buffer.length);
                } catch (IOException ignored) {
                }
            }
        }
    }

    @Override
    protected void onDestroy() {
        closeOutputPort();
        closeInputPort();
        for (MidiDevice d : openedDevices.values()) {
            try {
                d.close();
            } catch (IOException ignored) {
            }
        }
        openedDevices.clear();
        if (midiManager != null) {
            midiManager.unregisterDeviceCallback(deviceCallback);
        }
        super.onDestroy();
    }
}
