package com.usonly.app;

import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

public class CallActionReceiver extends BroadcastReceiver {
    public static final String ACTION_DECLINE = "com.usonly.app.ACTION_DECLINE";
    public static final String ACTION_LOCAL_CALL_EVENT = "usonly.call.event";
    public static final String PREFS_NAME = "usonly_call_prefs";
    public static final String KEY_PENDING_DECLINE = "pending_decline_event_id";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (ACTION_DECLINE.equals(intent.getAction())) {
            int notifId = intent.getIntExtra("notificationId", UsOnlyFirebaseMessagingService.CALL_NOTIFICATION_ID);
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.cancel(notifId);
            }

            String eventId = intent.getStringExtra("eventId");
            String senderUid = intent.getStringExtra("senderUid");

            if (eventId != null && !eventId.isEmpty()) {
                SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
                prefs.edit().putString(KEY_PENDING_DECLINE, eventId).apply();
            }

            Intent declineIntent = new Intent(ACTION_LOCAL_CALL_EVENT);
            declineIntent.putExtra("action", "decline");
            declineIntent.putExtra("eventId", eventId);
            declineIntent.putExtra("senderUid", senderUid);
            declineIntent.setPackage(context.getPackageName());
            context.sendBroadcast(declineIntent);
        }
    }
}
