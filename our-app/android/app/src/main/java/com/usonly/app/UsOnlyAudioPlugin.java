package com.usonly.app;

import android.app.KeyguardManager;
import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.view.WindowManager;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "UsOnlyAudio")
public class UsOnlyAudioPlugin extends Plugin {
    private static UsOnlyAudioPlugin activeInstance;
    private static JSObject pendingAction;
    private BroadcastReceiver callEventReceiver;

    public static void handlePendingAction(JSObject action) {
        if (action == null) return;
        pendingAction = action;
        if (activeInstance != null) {
            activeInstance.notifyListeners("callAction", action, true);
        }
    }

    @Override
    public void load() {
        super.load();
        activeInstance = this;
        if (callEventReceiver == null) {
            callEventReceiver = new BroadcastReceiver() {
                @Override
                public void onReceive(Context context, Intent intent) {
                    String action = intent.getStringExtra("action");
                    String eventId = intent.getStringExtra("eventId");
                    String senderUid = intent.getStringExtra("senderUid");
                    JSObject obj = new JSObject();
                    obj.put("type", "call");
                    obj.put("action", action != null ? action : "");
                    if (eventId != null) obj.put("eventId", eventId);
                    if (senderUid != null) obj.put("senderUid", senderUid);
                    if ("decline".equals(action) && eventId != null && !eventId.isEmpty()) {
                        SharedPreferences prefs = context.getSharedPreferences(
                            CallActionReceiver.PREFS_NAME, Context.MODE_PRIVATE
                        );
                        prefs.edit().remove(CallActionReceiver.KEY_PENDING_DECLINE).apply();
                    }
                    notifyListeners("callAction", obj, true);
                }
            };
            IntentFilter filter = new IntentFilter(CallActionReceiver.ACTION_LOCAL_CALL_EVENT);
            ContextCompat.registerReceiver(
                getContext(),
                callEventReceiver,
                filter,
                ContextCompat.RECEIVER_NOT_EXPORTED
            );
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (callEventReceiver != null) {
            try {
                getContext().unregisterReceiver(callEventReceiver);
            } catch (Exception ignored) {}
            callEventReceiver = null;
        }
        if (activeInstance == this) {
            activeInstance = null;
        }
        super.handleOnDestroy();
    }

    private AudioManager getAudioManager() {
        return (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
    }

    @PluginMethod
    public void getPendingAction(PluginCall call) {
        JSObject result = pendingAction;
        pendingAction = null;

        SharedPreferences prefs = getContext().getSharedPreferences(
            CallActionReceiver.PREFS_NAME, Context.MODE_PRIVATE
        );
        String pendingDecline = prefs.getString(CallActionReceiver.KEY_PENDING_DECLINE, null);
        if (pendingDecline != null && !pendingDecline.isEmpty()) {
            prefs.edit().remove(CallActionReceiver.KEY_PENDING_DECLINE).apply();
            JSObject declineObj = new JSObject();
            declineObj.put("type", "call");
            declineObj.put("action", "decline");
            declineObj.put("eventId", pendingDecline);
            if (result == null) {
                result = declineObj;
            }
        }

        JSObject ret = new JSObject();
        if (result != null) {
            ret.put("action", result);
        } else {
            ret.put("action", JSObject.NULL);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void cancelCallNotification(PluginCall call) {
        NotificationManager nm = (NotificationManager) getContext().getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.cancel(UsOnlyFirebaseMessagingService.CALL_NOTIFICATION_ID);
        }
        call.resolve();
    }

    @PluginMethod
    public void setLockScreenMode(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        boolean dismissKeyguard = Boolean.TRUE.equals(call.getBoolean("dismissKeyguard", false));
        if (getActivity() == null) {
            call.resolve();
            return;
        }
        getActivity().runOnUiThread(() -> {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
                getActivity().setShowWhenLocked(enabled);
                getActivity().setTurnScreenOn(enabled);
            } else {
                if (enabled) {
                    getActivity().getWindow().addFlags(
                        WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED |
                        WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON |
                        WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                    );
                } else {
                    getActivity().getWindow().clearFlags(
                        WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED |
                        WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON |
                        WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
                    );
                }
            }
            if (enabled) {
                getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            } else {
                getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            }
            if (dismissKeyguard && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                KeyguardManager km = (KeyguardManager) getContext().getSystemService(Context.KEYGUARD_SERVICE);
                if (km != null) {
                    km.requestDismissKeyguard(getActivity(), null);
                }
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void setSpeakerphoneOn(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", true));
        AudioManager am = getAudioManager();
        if (am == null) {
            call.reject("AudioManager unavailable");
            return;
        }

        try {
            am.setMode(AudioManager.MODE_IN_COMMUNICATION);

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                int targetType = enabled
                    ? AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
                    : AudioDeviceInfo.TYPE_BUILTIN_EARPIECE;
                AudioDeviceInfo targetDevice = null;
                for (AudioDeviceInfo device : am.getAvailableCommunicationDevices()) {
                    if (device.getType() == targetType) {
                        targetDevice = device;
                        break;
                    }
                }
                if (targetDevice != null) {
                    am.setCommunicationDevice(targetDevice);
                } else if (!enabled) {
                    am.clearCommunicationDevice();
                }
            } else {
                am.setSpeakerphoneOn(enabled);
            }

            JSObject ret = new JSObject();
            ret.put("enabled", enabled);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed to set audio route: " + e.getMessage());
        }
    }

    @PluginMethod
    public void isSpeakerphoneOn(PluginCall call) {
        AudioManager am = getAudioManager();
        boolean isOn = false;
        if (am != null) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                AudioDeviceInfo current = am.getCommunicationDevice();
                if (current != null) {
                    isOn = (current.getType() == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER);
                } else {
                    isOn = am.isSpeakerphoneOn();
                }
            } else {
                isOn = am.isSpeakerphoneOn();
            }
        }
        JSObject ret = new JSObject();
        ret.put("enabled", isOn);
        call.resolve(ret);
    }

    @PluginMethod
    public void resetAudio(PluginCall call) {
        AudioManager am = getAudioManager();
        if (am != null) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    am.clearCommunicationDevice();
                }
                am.setSpeakerphoneOn(false);
                am.setMode(AudioManager.MODE_NORMAL);
            } catch (Exception ignored) {}
        }
        call.resolve();
    }

    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        try {
            Context ctx = getContext();
            Intent intent;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, ctx.getPackageName());
            } else {
                intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
                    .setData(Uri.fromParts("package", ctx.getPackageName(), null));
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not open notification settings: " + e.getMessage());
        }
    }

    @PluginMethod
    public void openFullScreenSettings(PluginCall call) {
        try {
            Context ctx = getContext();
            Intent intent;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                intent = new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT)
                    .setData(Uri.fromParts("package", ctx.getPackageName(), null));
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, ctx.getPackageName());
            } else {
                intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
                    .setData(Uri.fromParts("package", ctx.getPackageName(), null));
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not open full-screen settings: " + e.getMessage());
        }
    }
}
