package com.paksap.app;

import android.app.*;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

/** Keeps only a live, user-started call eligible for background execution.
 * This service never records media or starts a call; WebRTC stays in the Activity. */
public final class OngoingCallService extends Service {
    static final String CHANNEL="paksap_ongoing_call";
    static final int ID=189;
    private PowerManager.WakeLock wake;
    @Override public IBinder onBind(Intent intent){return null;}
    @Override public int onStartCommand(Intent intent,int flags,int startId){
        if(intent==null){stopSelf();return START_NOT_STICKY;}
        try{
            NotificationManager manager=getSystemService(NotificationManager.class);
            manager.createNotificationChannel(new NotificationChannel(CHANNEL,"Ongoing calls",NotificationManager.IMPORTANCE_LOW));
            PendingIntent open=intent.getParcelableExtra("open"),end=intent.getParcelableExtra("end");
            Notification.Builder b=new Notification.Builder(this,CHANNEL)
                .setSmallIcon(android.R.drawable.sym_call_incoming).setContentTitle("PAKSAP call in progress")
                .setContentText("Return to the call or end it here.").setOngoing(true).setOnlyAlertOnce(true)
                .setVisibility(Notification.VISIBILITY_PRIVATE).setCategory(Notification.CATEGORY_CALL).setContentIntent(open);
            if(open!=null)b.addAction(new Notification.Action.Builder(android.R.drawable.ic_menu_send,"Chat",open).build());
            if(end!=null)b.addAction(new Notification.Action.Builder(android.R.drawable.ic_menu_close_clear_cancel,"End call",end).build());
            int type=ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK;
            if(Build.VERSION.SDK_INT>=30){
                if(intent.getBooleanExtra("mic",false))type|=ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
                if(intent.getBooleanExtra("video",false))type|=ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA;
            }
            if(Build.VERSION.SDK_INT>=29)startForeground(ID,b.build(),type);else startForeground(ID,b.build());
            if(wake==null){wake=getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"PAKSAP:OngoingCall");wake.setReferenceCounted(false);wake.acquire();}
        }catch(Exception failure){stopSelf();}
        return START_NOT_STICKY;
    }
    @Override public void onDestroy(){if(wake!=null&&wake.isHeld())wake.release();wake=null;stopForeground(STOP_FOREGROUND_REMOVE);super.onDestroy();}
}
