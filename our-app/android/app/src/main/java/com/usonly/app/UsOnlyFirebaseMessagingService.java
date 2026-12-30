package com.usonly.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import com.capacitorjs.plugins.pushnotifications.PushNotificationsPlugin;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import org.json.JSONObject;

public class UsOnlyFirebaseMessagingService extends FirebaseMessagingService {
    public static final int CALL_NOTIFICATION_ID = 9901;
    public static final String CALL_CHANNEL_ID = "usonly_calls";
    public static final String MSG_CHANNEL_ID = "usonly_messages";
    private static final String NOTIFY_ENDPOINT = "https://usonly-notify.vercel.app/api/notify";

    private static final int REQ_FULLSCREEN = 1001;
    private static final int REQ_ACCEPT = 1002;
    private static final int REQ_DECLINE = 1003;

    @Override
    public void onMessageReceived(@NonNull RemoteMessage remoteMessage) {
        super.onMessageReceived(remoteMessage);

        Map<String, String> data = remoteMessage.getData();
        String type = data != null ? data.get("type") : null;

        if ("call".equals(type)) {
            if (!MainActivity.isInForeground) {
                showIncomingCallNotification(data);
            }
        } else if ("call_end".equals(type)) {
            cancelIncomingCallNotification(this, data.get("eventId"));
        } else if ("message".equals(type)) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                createMessageNotificationChannel(nm);
            }
            if (!MainActivity.isInForeground) {
                showMessageNotification(data, nm);
            }
            sendDeliveryAck(data.get("eventId"), data.get("deliveryAck"));
        }

        PushNotificationsPlugin.sendRemoteMessage(remoteMessage);
    }

    private void sendDeliveryAck(String eventId, String deliveryAck) {
        if (eventId == null || eventId.isEmpty() || deliveryAck == null || deliveryAck.isEmpty()) return;
        HttpURLConnection conn = null;
        try {
            URL url = new URL(NOTIFY_ENDPOINT);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(4000);
            conn.setReadTimeout(4000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json");
            JSONObject body = new JSONObject();
            body.put("type", "ack_delivered");
            body.put("eventId", eventId);
            body.put("deliveryAck", deliveryAck);
            byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(bytes);
            }
            conn.getResponseCode();
        } catch (Exception ignored) {
            // If offline/interrupted, app.js will also mark deliveredAt on next open.
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void showMessageNotification(Map<String, String> data, NotificationManager nm) {
        if (nm == null) return;
        String senderUid = data.get("senderUid");
        String senderName = data.get("senderName");
        String senderHandle = data.get("senderHandle");
        String eventId = data.get("eventId");
        String title = data.get("title");
        String body = data.get("body");
        if (title == null || title.isEmpty()) {
            title = (senderName != null && !senderName.isEmpty()) ? senderName
                : (senderHandle != null && !senderHandle.isEmpty()) ? senderHandle : "UsOnly";
        }
        if (body == null || body.isEmpty()) body = "New message";

        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setAction("com.usonly.app.OPEN_CHAT");
        openIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        openIntent.putExtra("type", "message");
        openIntent.putExtra("senderUid", senderUid);
        openIntent.putExtra("senderName", senderName);
        openIntent.putExtra("senderHandle", senderHandle);
        openIntent.putExtra("eventId", eventId);

        int reqCode = senderUid != null ? Math.abs(senderUid.hashCode()) : 2001;
        PendingIntent contentIntent = PendingIntent.getActivity(this, reqCode, openIntent, flags);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, MSG_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_usonly)
            .setColor(0xFF8B5CF6)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setAutoCancel(true)
            .setDefaults(Notification.DEFAULT_ALL)
            .setContentIntent(contentIntent);

        nm.notify("chat_" + (senderUid != null ? senderUid : "default"), 1, builder.build());
    }

    @Override
    public void onNewToken(@NonNull String s) {
        super.onNewToken(s);
        PushNotificationsPlugin.onNewToken(s);
    }

    public static void cancelIncomingCallNotification(Context context, String eventId) {
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.cancel(CALL_NOTIFICATION_ID);
        }
        if (eventId != null && !eventId.isEmpty()) {
            Intent cancelIntent = new Intent(CallActionReceiver.ACTION_LOCAL_CALL_EVENT);
            cancelIntent.putExtra("action", "call_end");
            cancelIntent.putExtra("eventId", eventId);
            cancelIntent.setPackage(context.getPackageName());
            context.sendBroadcast(cancelIntent);
        }
    }

    private void showIncomingCallNotification(Map<String, String> data) {
        String callType = data.get("callType");
        String senderUid = data.get("senderUid");
        String senderName = data.get("senderName");
        String senderHandle = data.get("senderHandle");
        String eventId = data.get("eventId");
        String senderPeer = data.get("senderPeer");

        if (senderName == null || senderName.isEmpty()) {
            senderName = (senderHandle != null && !senderHandle.isEmpty()) ? senderHandle : "Someone";
        }

        boolean isVideo = "video".equalsIgnoreCase(callType);
        String title = senderName;
        String contentText = isVideo ? "Incoming video call" : "Incoming voice call";

        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        createCallNotificationChannel(nm);

        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;

        Intent fullScreenIntent = new Intent(this, MainActivity.class);
        fullScreenIntent.setAction("com.usonly.app.INCOMING_CALL");
        fullScreenIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        fullScreenIntent.putExtra("type", "call");
        fullScreenIntent.putExtra("callType", callType);
        fullScreenIntent.putExtra("senderUid", senderUid);
        fullScreenIntent.putExtra("senderName", senderName);
        fullScreenIntent.putExtra("senderHandle", senderHandle);
        fullScreenIntent.putExtra("eventId", eventId);
        fullScreenIntent.putExtra("senderPeer", senderPeer);
        fullScreenIntent.putExtra("autoAccept", false);

        PendingIntent fullScreenPendingIntent = PendingIntent.getActivity(
            this, REQ_FULLSCREEN, fullScreenIntent, flags
        );

        Intent acceptIntent = new Intent(this, MainActivity.class);
        acceptIntent.setAction("com.usonly.app.ACCEPT_CALL");
        acceptIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        acceptIntent.putExtra("type", "call");
        acceptIntent.putExtra("callType", callType);
        acceptIntent.putExtra("senderUid", senderUid);
        acceptIntent.putExtra("senderName", senderName);
        acceptIntent.putExtra("senderHandle", senderHandle);
        acceptIntent.putExtra("eventId", eventId);
        acceptIntent.putExtra("senderPeer", senderPeer);
        acceptIntent.putExtra("autoAccept", true);

        PendingIntent acceptPendingIntent = PendingIntent.getActivity(
            this, REQ_ACCEPT, acceptIntent, flags
        );

        Intent declineIntent = new Intent(this, CallActionReceiver.class);
        declineIntent.setAction(CallActionReceiver.ACTION_DECLINE);
        declineIntent.putExtra("notificationId", CALL_NOTIFICATION_ID);
        declineIntent.putExtra("eventId", eventId);
        declineIntent.putExtra("senderUid", senderUid);
        declineIntent.setPackage(getPackageName());

        PendingIntent declinePendingIntent = PendingIntent.getBroadcast(
            this, REQ_DECLINE, declineIntent, flags
        );

        Uri ringtoneUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CALL_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_usonly)
            .setColor(0xFF8B5CF6)
            .setContentTitle(title)
            .setContentText(contentText)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setAutoCancel(true)
            .setTimeoutAfter(45000)
            .setSound(ringtoneUri)
            .setVibrate(new long[]{0, 1000, 1000, 1000, 1000})
            .setContentIntent(fullScreenPendingIntent)
            .setFullScreenIntent(fullScreenPendingIntent, true)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Decline", declinePendingIntent)
            .addAction(android.R.drawable.ic_menu_call, "Accept", acceptPendingIntent);

        Notification notification = builder.build();
        notification.flags |= Notification.FLAG_INSISTENT;
        nm.notify(CALL_NOTIFICATION_ID, notification);
    }

    private void createMessageNotificationChannel(NotificationManager nm) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = nm.getNotificationChannel(MSG_CHANNEL_ID);
            if (channel == null) {
                channel = new NotificationChannel(
                    MSG_CHANNEL_ID,
                    "Messages",
                    NotificationManager.IMPORTANCE_HIGH
                );
                channel.setDescription("Chat message notifications");
                channel.enableVibration(true);
                channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
                nm.createNotificationChannel(channel);
            }
        }
    }

    private void createCallNotificationChannel(NotificationManager nm) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = nm.getNotificationChannel(CALL_CHANNEL_ID);
            if (channel == null) {
                channel = new NotificationChannel(
                    CALL_CHANNEL_ID,
                    "Incoming Calls",
                    NotificationManager.IMPORTANCE_HIGH
                );
                channel.setDescription("Voice and video call alerts");
                channel.enableVibration(true);
                channel.setVibrationPattern(new long[]{0, 1000, 1000, 1000, 1000});
                channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);

                Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
                AudioAttributes audioAttributes = new AudioAttributes.Builder()
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .build();
                channel.setSound(soundUri, audioAttributes);
                nm.createNotificationChannel(channel);
            }
        }
    }
}
