package com.usonly.app;

import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.JSObject;

public class MainActivity extends BridgeActivity {
    public static volatile boolean isInForeground = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(UsOnlyAudioPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(false);
            setTurnScreenOn(false);
        }
        dispatchIntent(getIntent());
    }

    @Override
    public void onResume() {
        super.onResume();
        isInForeground = true;
    }

    @Override
    public void onPause() {
        isInForeground = false;
        super.onPause();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        dispatchIntent(intent);
    }

    private void dispatchIntent(Intent intent) {
        if (intent == null) return;
        String type = intent.getStringExtra("type");
        if (type == null || type.isEmpty()) return;

        JSObject payload = new JSObject();
        payload.put("type", type);

        if ("call".equals(type)) {
            boolean autoAccept = intent.getBooleanExtra("autoAccept", false);
            payload.put("action", autoAccept ? "accept" : "ring");
            payload.put("autoAccept", autoAccept);
            putIfPresent(payload, intent, "callType");
            putIfPresent(payload, intent, "senderUid");
            putIfPresent(payload, intent, "senderName");
            putIfPresent(payload, intent, "senderHandle");
            putIfPresent(payload, intent, "eventId");
            putIfPresent(payload, intent, "senderPeer");

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                setShowWhenLocked(true);
                setTurnScreenOn(true);
            }

            if (autoAccept) {
                NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    nm.cancel(UsOnlyFirebaseMessagingService.CALL_NOTIFICATION_ID);
                }
            }
            UsOnlyAudioPlugin.handlePendingAction(payload);
        } else if ("message".equals(type)) {
            payload.put("action", "open");
            putIfPresent(payload, intent, "senderUid");
            putIfPresent(payload, intent, "senderName");
            putIfPresent(payload, intent, "senderHandle");
            putIfPresent(payload, intent, "eventId");
            UsOnlyAudioPlugin.handlePendingAction(payload);
        }

        // Prevent re-handling the same intent on configuration changes
        intent.removeExtra("type");
    }

    private void putIfPresent(JSObject target, Intent intent, String key) {
        String value = intent.getStringExtra(key);
        if (value != null && !value.isEmpty()) {
            target.put(key, value);
        }
    }
}
