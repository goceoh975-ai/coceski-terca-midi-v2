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
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

public class MainActivity extends AppCompatActivity {

    private static final String FALLBACK_URL = "https://pa5x-harmony-studio.lovable.app";
    private static final int MAX_INCOMING_QUEUE = 512;
    private static final int DRAIN_BATCH_SIZE = 64;

    private WebView webView;
    private MidiManager midiManager;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Map<Integer, MidiDevice> openedDevices = new ConcurrentHashMap<>();
    private final Object deviceLock = new Object();
    private final Object midiOutLock = new Object();
    private MidiOutputPort activeOutputPort = null;
    private MidiInputPort activeInputPort = null;
    private volatile int selectedInputId = -1;
    private volatile int selectedOutputId = -1;
    private volatile int activeOutChannelsMask = 0;
    private volatile boolean activityDestroyed = false;
    private final ConcurrentLinkedQueue<int[]> incomingMidiQueue = new ConcurrentLinkedQueue<>();
    private final AtomicInteger incomingQueueSize = new AtomicInteger(0);
    private final AtomicInteger pendingPitchBend = new AtomicInteger(-1);
    private final AtomicBoolean midiDrainScheduled = new AtomicBoolean(false);
    private final byte[] txBuf3 = new byte[3];
    private final byte[] txBuf2 = new byte[2];

    private void drainIncomingMidiQueue() {
        midiDrainScheduled.set(false);
        if (activityDestroyed || webView == null || isFinishing() || isDestroyed()) {
            incomingMidiQueue.clear();
            incomingQueueSize.set(0);
            return;
        }
        StringBuilder sb = new StringBuilder("[");
        int count = 0;
        int[] item;
        while (count < DRAIN_BATCH_SIZE && (item = incomingMidiQueue.poll()) != null) {
            incomingQueueSize.updateAndGet(v -> v > 0 ? v - 1 : 0);
            if (count > 0) sb.append(',');
            sb.append('[').append(item[0]).append(',').append(item[1]).append(',').append(item[2]).append(']');
            count++;
        }
        int pb = pendingPitchBend.getAndSet(-1);
        if (pb >= 0) {
            int pbStatus = (pb >> 16) & 0xFF;
            int pbD1 = (pb >> 8) & 0x7F;
            int pbD2 = pb & 0x7F;
            if (count > 0) sb.append(',');
            sb.append('[').append(pbStatus).append(',').append(pbD1).append(',').append(pbD2).append(']');
            count++;
        }
        sb.append(']');

        if (count > 0) {
            final String payload = sb.toString();
            try {
                webView.evaluateJavascript(
                    "window.__onAndroidMidiBatch && window.__onAndroidMidiBatch(" + payload + ");",
                    null
                );
            } catch (Throwable ignored) {
            }
        }

        if (!incomingMidiQueue.isEmpty() && midiDrainScheduled.compareAndSet(false, true)) {
            mainHandler.post(this::drainIncomingMidiQueue);
        }
    }

    private final class ResettableMidiReceiver extends MidiReceiver {
        private int runningStatus = 0;
        private boolean inSysEx = false;
        private int pendingDataCount = 0;
        private int pendingD1 = 0;

        void reset() {
            runningStatus = 0;
            inSysEx = false;
            pendingDataCount = 0;
            pendingD1 = 0;
        }

        @Override
        public void onSend(byte[] msg, int offset, int count, long timestamp) {
            if (activityDestroyed || msg == null || count <= 0 || offset < 0) return;
            int end = offset + count;
            if (end > msg.length) {
                end = msg.length;
            }
            boolean enqueued = false;

            for (int idx = offset; idx < end; idx++) {
                int b = msg[idx] & 0xFF;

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
                    int d1 = pendingD1 & 0x7F;
                    int d2 = b & 0x7F;
                    pendingDataCount = 0;

                    // Keep Note ON (0x90), Note OFF (0x80), Pitch Bend (0xE0, coalesced),
                    // CC 64 Sustain, CC 11 Expression, CC 1 Modulation, CC 5 Portamento Time, CC 65 Portamento ON/OFF, CC 68 Legato
                    if (cmd == 0xE0) {
                        pendingPitchBend.set(((runningStatus & 0xFF) << 16) | (d1 << 8) | d2);
                        enqueued = true;
                    } else if (cmd == 0x90 || cmd == 0x80 || (cmd == 0xB0 && (d1 == 64 || d1 == 11 || d1 == 1 || d1 == 5 || d1 == 65 || d1 == 68))) {
                        boolean isUrgent = cmd == 0x80 || (cmd == 0x90 && d2 == 0) || (cmd == 0xB0 && d1 == 64 && d2 == 0);
                        int currentSize = incomingQueueSize.get();
                        if (currentSize < MAX_INCOMING_QUEUE || isUrgent) {
                            incomingMidiQueue.offer(new int[]{runningStatus, d1, d2});
                            incomingQueueSize.incrementAndGet();
                            enqueued = true;
                        }
                    }
                }
            }

            if (enqueued && midiDrainScheduled.compareAndSet(false, true)) {
                mainHandler.post(MainActivity.this::drainIncomingMidiQueue);
            }
        }
    }

    private final ResettableMidiReceiver midiReceiver = new ResettableMidiReceiver();

    private final MidiManager.DeviceCallback deviceCallback = new MidiManager.DeviceCallback() {
        @Override
        public void onDeviceAdded(MidiDeviceInfo device) {
            if (!activityDestroyed) {
                notifyDevicesChanged();
            }
        }

        @Override
        public void onDeviceRemoved(MidiDeviceInfo device) {
            if (device == null) return;
            int id = device.getId();
            synchronized (deviceLock) {
                if (id == selectedInputId) {
                    closeOutputPort();
                    selectedInputId = -1;
                }
                if (id == selectedOutputId) {
                    closeInputPort();
                    selectedOutputId = -1;
                }
                MidiDevice opened = openedDevices.remove(id);
                if (opened != null) {
                    try {
                        opened.close();
                    } catch (Throwable ignored) {
                    }
                }
            }
            if (!activityDestroyed) {
                notifyDevicesChanged();
            }
        }
    };

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        activityDestroyed = false;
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
            if (!activityDestroyed && webView != null && !isFinishing() && !isDestroyed()) {
                try {
                    webView.evaluateJavascript("window.__onAndroidMidiDevices && window.__onAndroidMidiDevices();", null);
                } catch (Throwable ignored) {
                }
            }
        });
    }

    private void closeOutputPort() {
        synchronized (deviceLock) {
            if (activeOutputPort != null) {
                try {
                    activeOutputPort.disconnect(midiReceiver);
                } catch (Throwable ignored) {
                }
                try {
                    activeOutputPort.close();
                } catch (Throwable ignored) {
                }
                activeOutputPort = null;
            }
            pendingPitchBend.set(-1);
            midiReceiver.reset();
        }
    }

    private void closeInputPort() {
        synchronized (midiOutLock) {
            if (activeInputPort != null) {
                try {
                    activeInputPort.close();
                } catch (Throwable ignored) {
                }
                activeInputPort = null;
            }
        }
    }

    private void closeDeviceIfUnused(int id) {
        if (id < 0) return;
        synchronized (deviceLock) {
            if (selectedInputId == id || selectedOutputId == id) return;
            MidiDevice dev = openedDevices.remove(id);
            if (dev != null) {
                try {
                    dev.close();
                } catch (Throwable ignored) {
                }
            }
        }
    }

    private void attachOutputPort(int id, MidiDevice device) {
        synchronized (deviceLock) {
            if (activityDestroyed || selectedInputId != id) {
                closeDeviceIfUnused(id);
                return;
            }
            closeOutputPort();
            try {
                MidiOutputPort port = device.openOutputPort(0);
                if (port != null) {
                    midiReceiver.reset();
                    port.connect(midiReceiver);
                    activeOutputPort = port;
                }
            } catch (Throwable ignored) {
                activeOutputPort = null;
            }
        }
    }

    private void attachInputPort(int id, MidiDevice device) {
        synchronized (deviceLock) {
            if (activityDestroyed || selectedOutputId != id) {
                closeDeviceIfUnused(id);
                return;
            }
            closeInputPort();
            try {
                MidiInputPort port = device.openInputPort(0);
                synchronized (midiOutLock) {
                    activeInputPort = port;
                }
            } catch (Throwable ignored) {
                synchronized (midiOutLock) {
                    activeInputPort = null;
                }
            }
        }
    }

    @SuppressWarnings("deprecation")
    private MidiDeviceInfo findDeviceById(int id) {
        if (midiManager == null) return null;
        try {
            for (MidiDeviceInfo info : midiManager.getDevices()) {
                if (info.getId() == id) return info;
            }
        } catch (Throwable ignored) {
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
            if (midiManager == null || activityDestroyed || idStr == null || idStr.isEmpty()) return;
            try {
                int id = Integer.parseInt(idStr);
                int prevId;
                MidiDevice existing;
                synchronized (deviceLock) {
                    if (selectedInputId == id && activeOutputPort != null) {
                        return;
                    }
                    prevId = selectedInputId;
                    selectedInputId = id;
                    closeOutputPort();
                    existing = openedDevices.get(id);
                }
                if (prevId != id) {
                    closeDeviceIfUnused(prevId);
                }
                if (existing != null) {
                    attachOutputPort(id, existing);
                    return;
                }
                MidiDeviceInfo info = findDeviceById(id);
                if (info == null) return;
                midiManager.openDevice(info, device -> {
                    if (device == null) return;
                    boolean shouldKeep;
                    synchronized (deviceLock) {
                        shouldKeep = !activityDestroyed && (selectedInputId == id || selectedOutputId == id);
                        if (!shouldKeep) {
                            try {
                                device.close();
                            } catch (Throwable ignored) {
                            }
                            return;
                        }
                        MidiDevice prior = openedDevices.put(id, device);
                        if (prior != null && prior != device) {
                            // Keep existing handle to avoid tearing down an active port on the other direction
                            openedDevices.put(id, prior);
                            try {
                                device.close();
                            } catch (Throwable ignored) {
                            }
                            attachOutputPort(id, prior);
                            return;
                        }
                    }
                    attachOutputPort(id, device);
                }, mainHandler);
            } catch (Throwable ignored) {
            }
        }

        @JavascriptInterface
        public void selectOutput(String idStr) {
            if (midiManager == null || activityDestroyed || idStr == null || idStr.isEmpty()) return;
            try {
                int id = Integer.parseInt(idStr);
                int prevId;
                MidiDevice existing;
                synchronized (deviceLock) {
                    if (selectedOutputId == id && activeInputPort != null) {
                        return;
                    }
                    prevId = selectedOutputId;
                    selectedOutputId = id;
                    closeInputPort();
                    existing = openedDevices.get(id);
                }
                if (prevId != id) {
                    closeDeviceIfUnused(prevId);
                }
                if (existing != null) {
                    attachInputPort(id, existing);
                    return;
                }
                MidiDeviceInfo info = findDeviceById(id);
                if (info == null) return;
                midiManager.openDevice(info, device -> {
                    if (device == null) return;
                    boolean shouldKeep;
                    synchronized (deviceLock) {
                        shouldKeep = !activityDestroyed && (selectedOutputId == id || selectedInputId == id);
                        if (!shouldKeep) {
                            try {
                                device.close();
                            } catch (Throwable ignored) {
                            }
                            return;
                        }
                        MidiDevice prior = openedDevices.put(id, device);
                        if (prior != null && prior != device) {
                            openedDevices.put(id, prior);
                            try {
                                device.close();
                            } catch (Throwable ignored) {
                            }
                            attachInputPort(id, prior);
                            return;
                        }
                    }
                    attachInputPort(id, device);
                }, mainHandler);
            } catch (Throwable ignored) {
            }
        }

        @JavascriptInterface
        public void sendMidi(int status, int d1, int d2) {
            synchronized (midiOutLock) {
                if (activeInputPort == null) return;
                try {
                    int s = status & 0xFF;
                    int cmd = s & 0xF0;
                    if (cmd == 0x90 && (d2 & 0x7F) > 0) {
                        activeOutChannelsMask |= (1 << (s & 0x0F));
                    }
                    if (cmd == 0xC0 || cmd == 0xD0) {
                        txBuf2[0] = (byte) s;
                        txBuf2[1] = (byte) (d1 & 0x7F);
                        activeInputPort.send(txBuf2, 0, 2);
                    } else {
                        txBuf3[0] = (byte) s;
                        txBuf3[1] = (byte) (d1 & 0x7F);
                        txBuf3[2] = (byte) (d2 & 0x7F);
                        activeInputPort.send(txBuf3, 0, 3);
                    }
                } catch (Throwable ignored) {
                }
            }
        }

        private void sendPanicNoteOffChunk(int mask, int startNote) {
            if (activityDestroyed || startNote >= 128) return;
            synchronized (midiOutLock) {
                if (activeInputPort == null) return;
                int endNote = Math.min(128, startNote + 16);
                try {
                    txBuf3[2] = 0;
                    for (int n = startNote; n < endNote; n++) {
                        txBuf3[1] = (byte) n;
                        for (int ch = 0; ch < 16; ch++) {
                            if ((mask & (1 << ch)) != 0) {
                                txBuf3[0] = (byte) (0x80 | ch);
                                activeInputPort.send(txBuf3, 0, 3);
                            }
                        }
                    }
                } catch (Throwable ignored) {
                    return;
                }
            }
            if (startNote + 16 < 128) {
                final int nextNote = startNote + 16;
                mainHandler.postDelayed(() -> sendPanicNoteOffChunk(mask, nextNote), 2);
            }
        }

        @JavascriptInterface
        public void sendPanic() {
            final int mask = activeOutChannelsMask | 0b111;
            synchronized (midiOutLock) {
                if (activeInputPort == null) return;
                try {
                    for (int ch = 0; ch < 3; ch++) {
                        txBuf3[0] = (byte) (0xB0 | ch);
                        txBuf3[2] = 127;

                        txBuf3[1] = 11; // Expression = 127 (restore full volume)
                        activeInputPort.send(txBuf3, 0, 3);

                        txBuf3[1] = 7; // Channel Volume = 127 (restore full volume)
                        activeInputPort.send(txBuf3, 0, 3);
                    }
                    for (int ch = 0; ch < 16; ch++) {
                        txBuf3[0] = (byte) (0xB0 | ch);
                        txBuf3[2] = 0;

                        txBuf3[1] = 64; // Sustain Off
                        activeInputPort.send(txBuf3, 0, 3);

                        txBuf3[1] = 120; // All Sound Off
                        activeInputPort.send(txBuf3, 0, 3);

                        txBuf3[1] = 121; // Reset All Controllers
                        activeInputPort.send(txBuf3, 0, 3);

                        txBuf3[1] = 123; // All Notes Off
                        activeInputPort.send(txBuf3, 0, 3);

                        txBuf3[0] = (byte) (0xE0 | ch); // Pitch Bend Center
                        txBuf3[1] = 0;
                        txBuf3[2] = 64;
                        activeInputPort.send(txBuf3, 0, 3);
                    }
                } catch (Throwable ignored) {
                }
            }
            mainHandler.postDelayed(() -> sendPanicNoteOffChunk(mask, 0), 2);
        }
    }

    @Override
    protected void onDestroy() {
        activityDestroyed = true;
        mainHandler.removeCallbacksAndMessages(null);
        incomingMidiQueue.clear();
        incomingQueueSize.set(0);
        pendingPitchBend.set(-1);
        synchronized (deviceLock) {
            selectedInputId = -1;
            selectedOutputId = -1;
            closeOutputPort();
            closeInputPort();
            for (MidiDevice d : openedDevices.values()) {
                try {
                    d.close();
                } catch (Throwable ignored) {
                }
            }
            openedDevices.clear();
        }
        if (midiManager != null) {
            try {
                midiManager.unregisterDeviceCallback(deviceCallback);
            } catch (Throwable ignored) {
            }
        }
        if (webView != null) {
            try {
                webView.removeJavascriptInterface("AndroidMidi");
                webView.stopLoading();
                webView.destroy();
            } catch (Throwable ignored) {
            }
            webView = null;
        }
        super.onDestroy();
    }
}
