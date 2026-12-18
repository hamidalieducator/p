package com.paksap.app;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.PixelFormat;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.SystemClock;
import android.util.Base64;
import android.util.DisplayMetrics;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;

/** User-approved, foreground-only MediaProjection transport. Each consent is
 * single-use; only one bounded in-memory frame can be pulled by the app.
 * No frame is stored to disk, logged, or sent over a native network API. */
public final class ScreenCaptureService extends Service {
    static final String START="com.paksap.screen.START", STOP="com.paksap.screen.STOP";
    private static final String CHANNEL="paksap_screen_share";
    private static final int NOTIFICATION_ID=187;
    private static final long POLL_TIMEOUT_MS=30_000;
    private static final class Session {
        final String id;
        volatile String status="pending";
        volatile String frame="";
        volatile int sequence=0;
        volatile long lastPoll=SystemClock.elapsedRealtime();
        Session(String id){this.id=id;}
    }
    private static volatile Session session;
    static synchronized boolean begin(String id){
        if(id==null||!id.matches("[a-f0-9]{32}"))return false;
        if(session!=null&&("active".equals(session.status)||"pending".equals(session.status)))return false;
        session=new Session(id);return true;
    }
    static String status(String id){Session s=session;return s!=null&&s.id.equals(id)?s.status:"stopped";}
    static synchronized String frame(String id,int after){
        Session s=session;
        if(s==null||!s.id.equals(id)||!"active".equals(s.status))return "";
        s.lastPoll=SystemClock.elapsedRealtime();
        return s.sequence>after?s.frame:"";
    }
    static synchronized void finish(String id,String state){
        Session s=session;
        if(s!=null&&s.id.equals(id)){s.status=state;s.frame="";}
    }
    static synchronized void cancelAll(){Session s=session;if(s!=null){s.status="stopped";s.frame="";}}
    private static synchronized boolean activate(String id){Session s=session;if(s==null||!s.id.equals(id)||!"pending".equals(s.status))return false;s.lastPoll=SystemClock.elapsedRealtime();s.status="active";return true;}
    static boolean isSession(String id){Session s=session;return s!=null&&s.id.equals(id);}
    static boolean running(String id){String status=status(id);return "pending".equals(status)||"active".equals(status);}
    private HandlerThread workerThread;
    private Handler worker;
    private MediaProjection projection;
    private VirtualDisplay display;
    private ImageReader reader;
    private String captureId="";
    private int density;
    private long lastFrameAt;
    private volatile boolean ending;
    private final Handler main=new Handler(android.os.Looper.getMainLooper());
    private final Runnable watchdog=new Runnable(){
        @Override public void run(){
            Session s=session;
            if(s==null||!s.id.equals(captureId)||!"active".equals(s.status)||SystemClock.elapsedRealtime()-s.lastPoll>POLL_TIMEOUT_MS){stopSelf();return;}
            main.postDelayed(this,1000);
        }
    };
    @Override public IBinder onBind(Intent intent){return null;}
    @Override public int onStartCommand(Intent intent,int flags,int startId){
        if(intent==null){stopSelf();return START_NOT_STICKY;}
        if(STOP.equals(intent.getAction())){
            if(captureId.equals(intent.getStringExtra("session")))stopSelf();
            return START_NOT_STICKY;
        }
        final String id=intent.getStringExtra("session");
        if(!START.equals(intent.getAction())||id==null){stopSelf();return START_NOT_STICKY;}
        if(projection!=null||worker!=null){finish(id,"error");stopSelf();return START_NOT_STICKY;}
        captureId=id;
        try{
            // Android requires the foreground service to be running before
            // consuming the system screen-capture grant.
            NotificationManager notifications=getSystemService(NotificationManager.class);
            NotificationChannel channel=new NotificationChannel(CHANNEL,"Active screen sharing",NotificationManager.IMPORTANCE_LOW);
            notifications.createNotificationChannel(channel);
            Intent stopIntent=new Intent(this,ScreenCaptureService.class).setAction(STOP).putExtra("session",captureId);
            PendingIntent stopAction=PendingIntent.getService(this,0,stopIntent,PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
            Notification notification=new Notification.Builder(this,CHANNEL).setSmallIcon(android.R.drawable.ic_menu_view)
                .setContentTitle("PAKSAP is sharing your screen").setContentText("Tap Stop sharing to end screen capture.")
                .setOngoing(true).setOnlyAlertOnce(true).addAction(new Notification.Action.Builder(android.R.drawable.ic_media_pause,"Stop sharing",stopAction).build()).build();
            if(Build.VERSION.SDK_INT>=29)startForeground(NOTIFICATION_ID,notification,ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
            else startForeground(NOTIFICATION_ID,notification);
            if(!running(id)){stopSelf();return START_NOT_STICKY;}
            Intent data=intent.getParcelableExtra("consent");
            if(intent.getIntExtra("result",Activity.RESULT_CANCELED)!=Activity.RESULT_OK||data==null)throw new IllegalStateException("Missing user grant");
            MediaProjectionManager manager=getSystemService(MediaProjectionManager.class);
            projection=manager.getMediaProjection(Activity.RESULT_OK,data);
            if(projection==null)throw new IllegalStateException("Capture grant unavailable");
            density=Math.max(1,intent.getIntExtra("density",getResources().getDisplayMetrics().densityDpi));
            int width=intent.getIntExtra("width",720),height=intent.getIntExtra("height",1280);
            workerThread=new HandlerThread("PaksapScreenFrames");workerThread.start();worker=new Handler(workerThread.getLooper());
            projection.registerCallback(new MediaProjection.Callback(){
                @Override public void onStop(){if(!ending){if(running(captureId))finish(captureId,"stopped");main.post(()->stopSelf());}}
                @Override public void onCapturedContentResize(int w,int h){if(!ending&&display!=null)resize(w,h);}
            },worker);
            // A projection grant is consumed by exactly one VirtualDisplay.
            worker.post(()->{
                try{
                    if(!running(id)||ending){main.post(()->stopSelf());return;}
                    int[] size=scaled(width,height);reader=newReader(size[0],size[1]);
                    display=projection.createVirtualDisplay("PAKSAP Screen",size[0],size[1],density,DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,reader.getSurface(),null,worker);
                    if(display==null)throw new IllegalStateException("No virtual display");
                    if(!activate(id)){main.post(()->stopSelf());return;}
                    main.postDelayed(watchdog,1000);
                }catch(Exception failure){finish(id,"error");main.post(()->stopSelf());}
            });
        }catch(Exception failure){finish(id,"error");stopSelf();}
        return START_NOT_STICKY;
    }
    private static int[] scaled(int w,int h){
        w=Math.max(1,w);h=Math.max(1,h);double scale=Math.min(1.0,960.0/Math.max(w,h));
        return new int[]{Math.max(2,((int)(w*scale))&~1),Math.max(2,((int)(h*scale))&~1)};
    }
    private ImageReader newReader(int w,int h){
        ImageReader images=ImageReader.newInstance(w,h,PixelFormat.RGBA_8888,2);
        images.setOnImageAvailableListener(this::onFrame,worker);return images;
    }
    private void resize(int w,int h){
        if(ending||display==null||reader==null)return;
        int[] size=scaled(w,h);if(size[0]==reader.getWidth()&&size[1]==reader.getHeight())return;
        ImageReader next=null;
        try{
            next=newReader(size[0],size[1]);display.resize(size[0],size[1],density);display.setSurface(next.getSurface());
            ImageReader old=reader;reader=next;old.close();
        }catch(Exception failure){if(next!=null)next.close();finish(captureId,"error");main.post(()->stopSelf());}
    }
    @Override public void onConfigurationChanged(Configuration config){
        super.onConfigurationChanged(config);
        // Modern app-window projection emits onCapturedContentResize instead.
        if(Build.VERSION.SDK_INT<34&&worker!=null){
            DisplayMetrics dm=getResources().getDisplayMetrics();int w=dm.widthPixels,h=dm.heightPixels;
            worker.post(()->resize(w,h));
        }
    }
    private void onFrame(ImageReader images){
        if(images!=reader||ending)return;
        try(Image image=images.acquireLatestImage()){
            if(image==null||!running(captureId))return;
            long now=SystemClock.elapsedRealtime();if(now-lastFrameAt<125)return;lastFrameAt=now;
            Session s=session;if(s==null||!s.id.equals(captureId)||!"active".equals(s.status))return;
            Image.Plane plane=image.getPlanes()[0];
            if(plane.getPixelStride()!=4)return;
            int width=image.getWidth(),height=image.getHeight(),padded=plane.getRowStride()/4;
            if(padded<width||padded>2048||height>960)return;
            Bitmap raw=null,cropped=null;
            try{
                raw=Bitmap.createBitmap(padded,height,Bitmap.Config.ARGB_8888);
                ByteBuffer buffer=plane.getBuffer();buffer.rewind();
                int bytes=raw.getByteCount();
                // Some drivers omit padding after the final image row.
                if(buffer.remaining()<bytes){byte[] copy=new byte[bytes];buffer.get(copy,0,Math.min(buffer.remaining(),bytes));buffer=ByteBuffer.wrap(copy);}
                raw.copyPixelsFromBuffer(buffer);
                cropped=padded==width?raw:Bitmap.createBitmap(raw,0,0,width,height);
                ByteArrayOutputStream out=new ByteArrayOutputStream(64*1024);
                if(!cropped.compress(Bitmap.CompressFormat.JPEG,65,out)||out.size()>512*1024)return;
                String encoded=Base64.encodeToString(out.toByteArray(),Base64.NO_WRAP);
                synchronized(ScreenCaptureService.class){
                    if(session==s&&"active".equals(s.status)){int n=s.sequence+1;s.frame=n+":"+encoded;s.sequence=n;}
                }
            }finally{if(cropped!=null&&cropped!=raw)cropped.recycle();if(raw!=null)raw.recycle();}
        }catch(Exception ignored){/* Dropped frame; the bounded mailbox remains safe. */}
    }
    @Override public void onDestroy(){
        ending=true;main.removeCallbacks(watchdog);
        if(running(captureId))finish(captureId,"stopped");
        Handler handler=worker;
        Runnable release=()->{
            if(display!=null){display.release();display=null;}
            if(reader!=null){reader.close();reader=null;}
            if(projection!=null){projection.stop();projection=null;}
            if(workerThread!=null){workerThread.quitSafely();workerThread=null;}
        };
        if(handler!=null)handler.post(release);else release.run();
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }
}
