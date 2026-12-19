package com.paksap.app;

import android.Manifest;
import android.app.Activity;
import android.app.PictureInPictureParams;
import android.app.RemoteAction;
import android.content.res.Configuration;
import android.graphics.drawable.Icon;
import android.util.Rational;
import android.app.AlertDialog;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.os.Build;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.media.projection.MediaProjectionManager;
import android.util.DisplayMetrics;
import android.os.Bundle;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.util.Base64;
import android.widget.Toast;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import android.webkit.PermissionRequest;
import android.webkit.GeolocationPermissions;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;
import java.io.ByteArrayInputStream;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;
import java.util.ArrayList;
import java.util.List;

/** Standalone PAKSAP activity with a bundled application shell. The HTTPS origin
 * is retained for the authenticated API and local encrypted storage; HTML, CSS,
 * JavaScript and static artwork are served from the signed APK, not a website. */
public class MainActivity extends Activity {
    private static final String HOST = "paksap-production.up.railway.app";
    private static final String APP_URL = "https://" + HOST + "/";
    private static final int MEDIA_REQUEST = 120;
    private static final int FILE_REQUEST = 121;
    private static final int BACKUP_REQUEST = 122;
    private static final int NOTIFICATION_REQUEST = 123;
    private static final int CHAT_EXPORT_REQUEST = 124;
    private static final int SCREEN_CAPTURE_REQUEST = 125;
    private static final int LOCATION_REQUEST = 126;
    private GeolocationPermissions.Callback locationCallback;
    private String locationOrigin="";
    private volatile String pendingScreenCapture="";
    private volatile boolean screenCapturePage=false;
    private String activeNativeCall="",callActionToken="";
    private boolean videoCall=false,callMic=false,serviceCamera=false;
    private static final String CALL_CHAT="com.paksap.call.CHAT",CALL_END="com.paksap.call.END";
    private final android.os.Handler callHandler=new android.os.Handler(android.os.Looper.getMainLooper());
    private static final int MAX_CHAT_EXPORT_BYTES = 8*1024*1024;
    private byte[] pendingChatExport;
    private static final String MESSAGE_CHANNEL="paksap_messages";
    private static final String CALL_CHANNEL="paksap_calls";
    private volatile boolean foreground=true;
    private volatile boolean trustedPage=false;
    private android.content.ClipboardManager clipboard;
    private static final int MAX_BACKUP_BYTES=32*1024*1024;
    private byte[] pendingBackup;
    private WebView web;
    private WebView mapWeb;
    private AlertDialog mapDialog;
    private AlertDialog youtubeDialog;
    private String mapSession="",mapAddress="";
    private PermissionRequest mediaRequest;
    private ValueCallback<Uri[]> fileRequest;
    private OnBackInvokedCallback appBackCallback;

    private boolean trusted(Uri url) {
        return url != null && "https".equals(url.getScheme()) && HOST.equalsIgnoreCase(url.getHost()) &&
                (url.getPort() == -1 || url.getPort() == 443) && url.getUserInfo() == null;
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        clipboard=getSystemService(android.content.ClipboardManager.class);
        web = new WebView(this);
        setContentView(web);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setGeolocationEnabled(true);
        settings.setAllowFileAccess(false);
        // Android document picker returns an explicitly user-granted content URI.
        // Cross-origin subframe navigation and file:// access remain disabled.
        settings.setAllowContentAccess(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setUserAgentString(settings.getUserAgentString() + " PAKSAPAndroid/5");
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web,false);
        WebView.setWebContentsDebuggingEnabled(false);
        web.addJavascriptInterface(new BackupExport(),"PaksapBackup");
        web.addJavascriptInterface(new ChatExport(),"PaksapChatExport");
        web.addJavascriptInterface(new LocalAlerts(),"PaksapAlerts");
        web.addJavascriptInterface(new DevicePermissions(),"PaksapPermissions");
        web.addJavascriptInterface(new AppNavigation(),"PaksapNavigation");
        web.addJavascriptInterface(new MapBridge(),"PaksapMaps");
        web.addJavascriptInterface(new YouTubeBridge(),"PaksapYouTube");
        web.addJavascriptInterface(new ReelsBridge(),"PaksapReels");
        web.addJavascriptInterface(new ScreenCaptureBridge(),"PaksapScreenCapture");
        web.addJavascriptInterface(new OngoingCallBridge(),"PaksapOngoingCall");
        if(Build.VERSION.SDK_INT>=33){
            appBackCallback=this::navigateBack;
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT,appBackCallback);
        }
        if(Build.VERSION.SDK_INT>=26){
            NotificationManager manager=getSystemService(NotificationManager.class);
            NotificationChannel messages=new NotificationChannel(MESSAGE_CHANNEL,"Encrypted messages",NotificationManager.IMPORTANCE_DEFAULT);
            NotificationChannel calls=new NotificationChannel(CALL_CHANNEL,"Incoming calls",NotificationManager.IMPORTANCE_HIGH);
            calls.enableVibration(true);
            manager.createNotificationChannel(messages);manager.createNotificationChannel(calls);
        }
        web.setWebViewClient(new WebViewClient() {
            @Override public void onPageStarted(WebView view,String url,android.graphics.Bitmap icon){stopAllScreenCapture();stopNativeCall();Uri current=Uri.parse(url==null?"":url);trustedPage=trusted(current);String path=current.getPath();screenCapturePage=trustedPage&&(path==null||path.isEmpty()||"/".equals(path)||"/index.html".equals(path));super.onPageStarted(view,url,icon);}
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                // Keep the production HTTPS origin within this installed app.
                // Separate Android packages intentionally have separate sandboxes;
                // restore an encrypted backup to migrate from a legacy preview.
                Uri url=request.getUrl();
                if(!trusted(url)||!"GET".equals(request.getMethod()))return null;
                String path=url.getPath();
                if(path==null)return null;
                if(path.equals("/")||path.equals("/index.html"))path="/index.html";
                else if(!path.startsWith("/assets/")&&!path.startsWith("/src/assets/")&&!path.equals("/downloads.html")&&!path.equals("/install-app.js")&&!path.equals("/offline.html")&&!path.equals("/manifest.webmanifest")&&!path.equals("/paksap-icon-192.png")&&!path.equals("/paksap-icon-512.png")&&!path.equals("/paksap-maskable-512.png"))return null;
                if(!path.matches("/[A-Za-z0-9_./-]+")||path.contains(".."))return null;
                String mime="application/octet-stream";
                if(path.endsWith(".html"))mime="text/html";
                else if(path.endsWith(".js")||path.endsWith(".mjs"))mime="text/javascript";
                else if(path.endsWith(".css"))mime="text/css";
                else if(path.endsWith(".json")||path.endsWith(".webmanifest"))mime="application/json";
                else if(path.endsWith(".png"))mime="image/png";
                else if(path.endsWith(".jpg")||path.endsWith(".jpeg"))mime="image/jpeg";
                else if(path.endsWith(".svg"))mime="image/svg+xml";
                else if(path.endsWith(".webp"))mime="image/webp";
                else if(path.endsWith(".woff2"))mime="font/woff2";
                else if(path.endsWith(".woff"))mime="font/woff";
                Map<String,String> headers=new HashMap<>();headers.put("Cache-Control","no-store");headers.put("X-Content-Type-Options","nosniff");
                try {
                    InputStream stream=getAssets().open("paksap-web"+path);
                    return new WebResourceResponse(mime,mime.startsWith("text/")||mime.contains("json")?"UTF-8":null,200,"OK",headers,stream);
                } catch(Exception missing) {
                    // Never load a version-mismatched bundle from the network.
                    return new WebResourceResponse("text/plain","UTF-8",404,"Not Found",headers,new ByteArrayInputStream("Application asset unavailable. Update PAKSAP.".getBytes(StandardCharsets.UTF_8)));
                }
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (!request.isForMainFrame()) return !trusted(request.getUrl());
                if (trusted(request.getUrl())) return false;
                // External downloads or help links are explicit user actions.
                // Never allow an untrusted page within the authenticated WebView.
                if (request.hasGesture() && "https".equals(request.getUrl().getScheme())) {
                    new AlertDialog.Builder(MainActivity.this).setTitle("Open external link?")
                        .setMessage(request.getUrl().getHost())
                        .setNegativeButton("Cancel",null)
                        .setPositiveButton("Open",(d,w)->{
                            try { startActivity(new Intent(Intent.ACTION_VIEW,request.getUrl())); }
                            catch(Exception ignored) {}
                        }).show();
                }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
                runOnUiThread(()->{
                    if(!foreground||web==null||!trusted(Uri.parse(origin))||!trusted(Uri.parse(web.getUrl()==null?"":web.getUrl()))||locationCallback!=null){callback.invoke(origin,false,false);return;}
                    if(checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)==PackageManager.PERMISSION_GRANTED||checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)==PackageManager.PERMISSION_GRANTED){callback.invoke(origin,true,false);return;}
                    locationCallback=callback;locationOrigin=origin;
                    requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION,Manifest.permission.ACCESS_COARSE_LOCATION},LOCATION_REQUEST);
                });
            }
            @Override public void onGeolocationPermissionsHidePrompt() {
                if(locationCallback!=null){locationCallback.invoke(locationOrigin,false,false);locationCallback=null;locationOrigin="";}
            }

            @Override public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(()->{
                    if (!foreground || web==null || !trusted(request.getOrigin()) || !trusted(Uri.parse(web.getUrl() == null ? "" : web.getUrl()))) { request.deny();return; }
                    if (mediaRequest != null) {request.deny();return;}
                    List<String> needed = new ArrayList<>();
                    for (String resource : request.getResources()) {
                        if (!PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource) && !PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) {
                            request.deny();return;
                        }
                        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource) && checkSelfPermission(Manifest.permission.CAMERA)!=PackageManager.PERMISSION_GRANTED)
                            needed.add(Manifest.permission.CAMERA);
                        else if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource) && checkSelfPermission(Manifest.permission.RECORD_AUDIO)!=PackageManager.PERMISSION_GRANTED)
                            needed.add(Manifest.permission.RECORD_AUDIO);
                    }
                    mediaRequest=request;
                    if (needed.isEmpty()) completeMediaPermission();
                    else requestPermissions(needed.toArray(new String[0]),MEDIA_REQUEST);
                });
            }
            @Override public void onPermissionRequestCanceled(PermissionRequest request) {
                if (mediaRequest==request) mediaRequest=null;
            }
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (!foreground || !trusted(Uri.parse(view.getUrl()==null?"":view.getUrl()))) return false;
                if (fileRequest!=null) fileRequest.onReceiveValue(null);
                fileRequest=callback;
                try { startActivityForResult(params.createIntent(),FILE_REQUEST);return true; }
                catch(Exception error){fileRequest.onReceiveValue(null);fileRequest=null;return false;}
            }
        });
        if (state==null || web.restoreState(state)==null) web.loadUrl(APP_URL);
    }

    /** No permission is requested until a user invokes a feature or presses
     * its individual permission button. Only the trusted app can open settings. */
    private final class DevicePermissions {
        @JavascriptInterface public String status(String kind) {
            if(!foreground||!trustedPage)return "unavailable";
            String permission="camera".equals(kind)?Manifest.permission.CAMERA:"microphone".equals(kind)?Manifest.permission.RECORD_AUDIO:null;
            if(permission==null)return "unavailable";
            return checkSelfPermission(permission)==PackageManager.PERMISSION_GRANTED?"granted":"not granted";
        }
        @JavascriptInterface public void openSettings(){runOnUiThread(()->{
            if(!foreground||web==null||!trusted(Uri.parse(web.getUrl()==null?"":web.getUrl())))return;
            try{startActivity(new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,Uri.parse("package:"+getPackageName())));}
            catch(Exception ignored){Toast.makeText(MainActivity.this,"Open Android Settings, Apps, PAKSAP, Permissions.",Toast.LENGTH_LONG).show();}
        });}
    }

    private final class LocalAlerts {
        private boolean allowed(){return Build.VERSION.SDK_INT<33||checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)==PackageManager.PERMISSION_GRANTED;}
        @JavascriptInterface public String permission(){return allowed()&&getSystemService(NotificationManager.class).areNotificationsEnabled()?"granted":"not granted";}
        @JavascriptInterface public void requestPermission(){runOnUiThread(()->{
            if(!foreground||web==null||!trusted(Uri.parse(web.getUrl()==null?"":web.getUrl())))return;
            if(Build.VERSION.SDK_INT>=33&&!allowed())requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},NOTIFICATION_REQUEST);
            else if(!getSystemService(NotificationManager.class).areNotificationsEnabled()){
                Intent settings=new Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS);settings.putExtra(android.provider.Settings.EXTRA_APP_PACKAGE,getPackageName());
                startActivity(settings);
            }
        });}
        @JavascriptInterface public void post(String kind){
            if(!"message".equals(kind)&&!"call".equals(kind))return;
            runOnUiThread(()->{
                if(web==null||!trusted(Uri.parse(web.getUrl()==null?"":web.getUrl()))||!allowed()||foreground)return;
                boolean call="call".equals(kind);
                NotificationManager manager=getSystemService(NotificationManager.class);
                Intent launch=new Intent(MainActivity.this,MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP|Intent.FLAG_ACTIVITY_CLEAR_TOP);
                PendingIntent target=PendingIntent.getActivity(MainActivity.this,0,launch,PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
                Notification.Builder builder=Build.VERSION.SDK_INT>=26?new Notification.Builder(MainActivity.this,call?CALL_CHANNEL:MESSAGE_CHANNEL):new Notification.Builder(MainActivity.this);
                builder.setSmallIcon(android.R.drawable.stat_notify_chat).setContentTitle("PAKSAP").setContentText(call?"Incoming encrypted call":"New encrypted message")
                    .setContentIntent(target).setAutoCancel(true).setVisibility(Notification.VISIBILITY_PRIVATE).setCategory(call?Notification.CATEGORY_CALL:Notification.CATEGORY_MESSAGE);
                if(Build.VERSION.SDK_INT>=26&&call)builder.setTimeoutAfter(30000);
                if(Build.VERSION.SDK_INT<26)builder.setDefaults(Notification.DEFAULT_ALL).setPriority(call?Notification.PRIORITY_HIGH:Notification.PRIORITY_DEFAULT);
                manager.notify(call?2:1,builder.build());
            });
        }
        @JavascriptInterface public void clearCall(){runOnUiThread(()->getSystemService(NotificationManager.class).cancel(2));}
    }
    @Override protected void onResume(){super.onResume();foreground=true;getSystemService(NotificationManager.class).cancel(1);}
    @Override protected void onPause(){foreground=false;dismissMap();dismissYouTube();super.onPause();}
    /** Only pass an already encrypted PAKSAP archive to the system's explicit
     * Save document dialog. No passphrase, account token or cloud credential is accepted. */
    private final class BackupExport {
        @JavascriptInterface public void saveEncryptedBackup(String encoded,String name) {
            if(encoded==null||encoded.length()>((long)MAX_BACKUP_BYTES*4/3+8)||name==null||!name.matches("PAKSAP-backup-[A-Za-z0-9_.-]{1,80}\\.paksap"))return;
            byte[] payload;
            try{payload=Base64.decode(encoded,Base64.DEFAULT);}catch(IllegalArgumentException ex){return;}
            byte[] magic="PAKSAP-BACKUP-V1\n".getBytes(StandardCharsets.UTF_8);
            if(payload.length<magic.length+44||payload.length>MAX_BACKUP_BYTES||!Arrays.equals(Arrays.copyOf(payload,magic.length),magic))return;
            runOnUiThread(()->{
                if(web==null||!trusted(Uri.parse(web.getUrl()==null?"":web.getUrl()))||pendingBackup!=null||pendingChatExport!=null)return;
                pendingBackup=payload;
                Intent intent=new Intent(Intent.ACTION_CREATE_DOCUMENT);intent.addCategory(Intent.CATEGORY_OPENABLE);intent.setType("application/octet-stream");intent.putExtra(Intent.EXTRA_TITLE,name);
                try{startActivityForResult(intent,BACKUP_REQUEST);}catch(Exception ex){pendingBackup=null;Toast.makeText(MainActivity.this,"Could not open file save dialog",Toast.LENGTH_LONG).show();}
            });
        }
    }
    /** Chat export is explicitly requested by a user from the bundled UI. The
     * system document picker chooses the destination; no network upload occurs. */
    private final class ChatExport {
        @JavascriptInterface public boolean copyChatText(String text) {
            if(text==null||text.getBytes(StandardCharsets.UTF_8).length>250000)return false;
            if(!foreground||!trustedPage||clipboard==null)return false;
            try {
                android.content.ClipData clip=android.content.ClipData.newPlainText("PAKSAP",text);
                if(Build.VERSION.SDK_INT>=33){
                    android.os.PersistableBundle extras=new android.os.PersistableBundle();
                    extras.putBoolean(android.content.ClipDescription.EXTRA_IS_SENSITIVE,true);
                    clip.getDescription().setExtras(extras);
                }
                clipboard.setPrimaryClip(clip);
                return true;
            } catch(Exception error){return false;}
        }
        // Only explicit user-invoked invitation content; the Android chooser
        // lets the user select the destination, never sends it automatically.
        @JavascriptInterface public boolean shareInvite(String text) {
            if(text==null||text.isEmpty()||text.getBytes(StandardCharsets.UTF_8).length>4096||!foreground||!trustedPage)return false;
            runOnUiThread(()->{
                if(!foreground||web==null||!trusted(Uri.parse(web.getUrl()==null?"":web.getUrl())))return;
                try{
                    Intent intent=new Intent(Intent.ACTION_SEND);intent.setType("text/plain");intent.putExtra(Intent.EXTRA_TEXT,text);
                    startActivity(Intent.createChooser(intent,"Share PAKSAP invitation"));
                }catch(Exception ex){Toast.makeText(MainActivity.this,"Could not share. Copy the invitation instead.",Toast.LENGTH_LONG).show();}
            });
            return true;
        }
        @JavascriptInterface public void saveChatFile(String encoded,String name,String mime) {
            if(encoded==null||encoded.length()>((long)MAX_CHAT_EXPORT_BYTES*4/3+8)||name==null||mime==null)return;
            boolean image=mime.equals("image/png")&&name.matches("PAKSAP-chat-[A-Za-z0-9_.-]{1,80}\\.png");
            boolean text=mime.equals("text/plain")&&name.matches("PAKSAP-chat-[A-Za-z0-9_.-]{1,80}\\.txt");
            if(!image&&!text)return;
            byte[] payload;
            try{payload=Base64.decode(encoded,Base64.DEFAULT);}catch(IllegalArgumentException ex){return;}
            if(payload.length==0||payload.length>MAX_CHAT_EXPORT_BYTES)return;
            if(image&&!Arrays.equals(Arrays.copyOf(payload,8),new byte[]{(byte)137,80,78,71,13,10,26,10}))return;
            runOnUiThread(()->{
                if(!foreground||web==null||!trusted(Uri.parse(web.getUrl()==null?"":web.getUrl()))||pendingBackup!=null||pendingChatExport!=null)return;
                pendingChatExport=payload;
                Intent intent=new Intent(Intent.ACTION_CREATE_DOCUMENT);intent.addCategory(Intent.CATEGORY_OPENABLE);intent.setType(mime);intent.putExtra(Intent.EXTRA_TITLE,name);
                try{startActivityForResult(intent,CHAT_EXPORT_REQUEST);}catch(Exception ex){pendingChatExport=null;Toast.makeText(MainActivity.this,"Could not open chat save dialog",Toast.LENGTH_LONG).show();}
            });
        }
    }
    private void completeMediaPermission() {
        PermissionRequest request=mediaRequest;mediaRequest=null;
        if(request==null)return;
        List<String> permitted=new ArrayList<>();
        for(String resource:request.getResources()){
            if(PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)&&checkSelfPermission(Manifest.permission.CAMERA)==PackageManager.PERMISSION_GRANTED)
                permitted.add(resource);
            if(PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)&&checkSelfPermission(Manifest.permission.RECORD_AUDIO)==PackageManager.PERMISSION_GRANTED)
                permitted.add(resource);
        }
        if(web!=null&&trustedPage&&trusted(Uri.parse(web.getUrl()==null?"":web.getUrl()))&&trusted(request.getOrigin())&&!permitted.isEmpty()) request.grant(permitted.toArray(new String[0]));else request.deny();
    }
    @Override public void onRequestPermissionsResult(int requestCode,String[] permissions,int[] results){
        super.onRequestPermissionsResult(requestCode,permissions,results);
        if(requestCode==MEDIA_REQUEST)completeMediaPermission();
        if(requestCode==LOCATION_REQUEST&&locationCallback!=null){
            boolean allowed=web!=null&&trustedPage&&trusted(Uri.parse(locationOrigin))&&trusted(Uri.parse(web.getUrl()==null?"":web.getUrl()))&&
                (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)==PackageManager.PERMISSION_GRANTED||checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)==PackageManager.PERMISSION_GRANTED);
            locationCallback.invoke(locationOrigin,allowed,false);locationCallback=null;locationOrigin="";
        }
        if(requestCode==NOTIFICATION_REQUEST&&web!=null&&trustedPage)web.evaluateJavascript("window.dispatchEvent(new Event('paksap:notification-permission'))",null);
    }
    private PendingIntent callAction(String action,int request){
        Intent launch=new Intent(this,MainActivity.class).setAction(action).putExtra("token",callActionToken)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP|Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(this,request,launch,PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
    }
    private void updateCallPip(){
        if(Build.VERSION.SDK_INT<26||activeNativeCall.isEmpty()||!videoCall||!getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE))return;
        List<RemoteAction> actions=new ArrayList<>();
        actions.add(new RemoteAction(Icon.createWithResource(this,android.R.drawable.ic_menu_send),"Chat","Open chat during call",callAction(CALL_CHAT,1871)));
        actions.add(new RemoteAction(Icon.createWithResource(this,android.R.drawable.ic_menu_close_clear_cancel),"End call","End call",callAction(CALL_END,1872)));
        try{setPictureInPictureParams(new PictureInPictureParams.Builder().setAspectRatio(new Rational(16,9)).setActions(actions).build());}catch(Exception ignored){}
    }
    private boolean enterCallPip(){
        if(Build.VERSION.SDK_INT<26||activeNativeCall.isEmpty()||!videoCall||!getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE))return false;
        try{updateCallPip();return enterPictureInPictureMode(new PictureInPictureParams.Builder().setAspectRatio(new Rational(16,9)).setActions(java.util.Arrays.asList(
            new RemoteAction(Icon.createWithResource(this,android.R.drawable.ic_menu_send),"Chat","Open chat during call",callAction(CALL_CHAT,1871)),
            new RemoteAction(Icon.createWithResource(this,android.R.drawable.ic_menu_close_clear_cancel),"End call","End call",callAction(CALL_END,1872)))).build());}catch(Exception ignored){return false;}
    }
    @Override protected void onUserLeaveHint(){super.onUserLeaveHint();if(!isFinishing())enterCallPip();}
    @Override public void onPictureInPictureModeChanged(boolean pip,Configuration config){
        super.onPictureInPictureModeChanged(pip,config);
        if(web!=null&&trustedPage)web.evaluateJavascript("document.documentElement.dataset.paksapNativePip='"+(pip?"true":"false")+"';window.dispatchEvent(new Event('paksap:pip-change'))",null);
    }
    @Override protected void onNewIntent(Intent intent){
        super.onNewIntent(intent);setIntent(intent);
        if(activeNativeCall.isEmpty()||!callActionToken.equals(intent.getStringExtra("token"))||web==null||!trustedPage)return;
        if(CALL_CHAT.equals(intent.getAction())){
            web.evaluateJavascript("window.dispatchEvent(new Event('paksap:call-chat'))",null);
        }else if(CALL_END.equals(intent.getAction())){
            final String token=callActionToken;
            web.evaluateJavascript("window.dispatchEvent(new Event('paksap:call-end'))",null);
            // An explicit user end action must release media even if a WebView
            // renderer stops responding. Normal hangup stops the service first.
            callHandler.postDelayed(()->{if(token.equals(callActionToken)&&!activeNativeCall.isEmpty()){stopNativeCall();finishAndRemoveTask();}},3000);
        }
    }
    private void stopNativeCall(){
        activeNativeCall="";callActionToken="";videoCall=false;callMic=false;serviceCamera=false;
        stopService(new Intent(this,OngoingCallService.class));
    }
    private final class OngoingCallBridge{
        @JavascriptInterface public void start(String id,boolean showVideo,boolean camera,boolean mic){
            runOnUiThread(()->{
                if(!screenCapturePage||!trustedPage||web==null||id==null||!id.matches("[A-Za-z0-9_-]{1,128}")||(!foreground&&!isInPictureInPictureMode()))return;
                if(!id.equals(activeNativeCall)){stopNativeCall();activeNativeCall=id;callActionToken=java.util.UUID.randomUUID().toString();}
                videoCall=showVideo;
                boolean useCamera=camera&&checkSelfPermission(Manifest.permission.CAMERA)==PackageManager.PERMISSION_GRANTED;
                boolean useMic=mic&&checkSelfPermission(Manifest.permission.RECORD_AUDIO)==PackageManager.PERMISSION_GRANTED;
                callMic=useMic;serviceCamera=useCamera;
                try{
                    Intent service=new Intent(MainActivity.this,OngoingCallService.class).putExtra("video",useCamera).putExtra("mic",useMic)
                        .putExtra("open",callAction(CALL_CHAT,1871)).putExtra("end",callAction(CALL_END,1872));
                    startForegroundService(service);updateCallPip();
                }catch(Exception ignored){}
            });
        }
        @JavascriptInterface public void stop(String id){runOnUiThread(()->{if(id!=null&&id.equals(activeNativeCall))stopNativeCall();});}
        @JavascriptInterface public boolean supported(){return Build.VERSION.SDK_INT>=26&&getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE);}
        @JavascriptInterface public void background(){runOnUiThread(()->{if(!activeNativeCall.isEmpty()&&trustedPage&&!enterCallPip())moveTaskToBack(true);});}
        @JavascriptInterface public void pictureInPicture(){runOnUiThread(()->{if(trustedPage)enterCallPip();});}
    }
    private void stopAllScreenCapture(){
        ScreenCaptureService.cancelAll();
        stopService(new Intent(this,ScreenCaptureService.class));
    }
    private final class ScreenCaptureBridge{
        @JavascriptInterface public boolean start(String id){
            if(!foreground||!screenCapturePage||!trustedPage||!pendingScreenCapture.isEmpty()||!ScreenCaptureService.begin(id))return false;
            pendingScreenCapture=id;
            runOnUiThread(()->{
                if(!foreground||!screenCapturePage||!ScreenCaptureService.running(id)){ScreenCaptureService.finish(id,"stopped");pendingScreenCapture="";return;}
                try{MediaProjectionManager manager=getSystemService(MediaProjectionManager.class);startActivityForResult(manager.createScreenCaptureIntent(),SCREEN_CAPTURE_REQUEST);}
                catch(Exception failure){ScreenCaptureService.finish(id,"error");pendingScreenCapture="";}
            });
            return true;
        }
        @JavascriptInterface public String status(String id){return screenCapturePage?ScreenCaptureService.status(id):"stopped";}
        @JavascriptInterface public String frame(String id,int sequence){return screenCapturePage?ScreenCaptureService.frame(id,sequence):"";}
        @JavascriptInterface public void stop(String id){
            if(id==null||!ScreenCaptureService.running(id))return;
            ScreenCaptureService.finish(id,"stopped");
            runOnUiThread(()->{if(ScreenCaptureService.isSession(id))stopService(new Intent(MainActivity.this,ScreenCaptureService.class));});
        }
    }
    @Override protected void onActivityResult(int requestCode,int resultCode,Intent data){
        super.onActivityResult(requestCode,resultCode,data);
        if(requestCode==SCREEN_CAPTURE_REQUEST){
            String id=pendingScreenCapture;pendingScreenCapture="";
            if(id.isEmpty()||!screenCapturePage||!ScreenCaptureService.running(id))return;
            if(resultCode!=RESULT_OK||data==null){ScreenCaptureService.finish(id,"denied");return;}
            try{
                DisplayMetrics metrics=new DisplayMetrics();getWindowManager().getDefaultDisplay().getRealMetrics(metrics);
                Intent service=new Intent(this,ScreenCaptureService.class).setAction(ScreenCaptureService.START)
                    .putExtra("session",id).putExtra("result",resultCode).putExtra("consent",data)
                    .putExtra("width",metrics.widthPixels).putExtra("height",metrics.heightPixels).putExtra("density",metrics.densityDpi);
                startForegroundService(service);
            }catch(Exception failure){ScreenCaptureService.finish(id,"error");}
            return;
        }
        if(requestCode==BACKUP_REQUEST){
            byte[] payload=pendingBackup;pendingBackup=null;
            if(resultCode==RESULT_OK&&data!=null&&data.getData()!=null&&payload!=null){
                Uri destination=data.getData();
                new Thread(()->{boolean success=false;try(OutputStream out=getContentResolver().openOutputStream(destination,"w")){if(out!=null){out.write(payload);out.flush();success=true;}}catch(Exception ignored){}
                    boolean saved=success;runOnUiThread(()->Toast.makeText(MainActivity.this,saved?"Encrypted backup saved to selected location":"Backup save failed. Local data is unchanged.",Toast.LENGTH_LONG).show());}).start();
            }
        }
        if(requestCode==CHAT_EXPORT_REQUEST){
            byte[] payload=pendingChatExport;pendingChatExport=null;
            if(resultCode==RESULT_OK&&data!=null&&data.getData()!=null&&payload!=null){
                Uri destination=data.getData();
                new Thread(()->{boolean success=false;try(OutputStream out=getContentResolver().openOutputStream(destination,"w")){if(out!=null){out.write(payload);out.flush();success=true;}}catch(Exception ignored){}
                    boolean saved=success;runOnUiThread(()->Toast.makeText(MainActivity.this,saved?"Chat copy saved to selected location":"Chat save failed. Local chat is unchanged.",Toast.LENGTH_LONG).show());}).start();
            }
        }
        if(requestCode==FILE_REQUEST&&fileRequest!=null){
            ValueCallback<Uri[]> callback=fileRequest;fileRequest=null;
            callback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode,data));
        }
    }
    @Override protected void onSaveInstanceState(Bundle state){if(web!=null)web.saveState(state);super.onSaveInstanceState(state);}
    /** Back is internal navigation, never a request to finish the Activity. */
    private void navigateBack(){
        if(web==null)return;
        Uri current=Uri.parse(web.getUrl()==null?"":web.getUrl());
        if(!trusted(current))return;
        String path=current.getPath();
        if(path==null||path.isEmpty()||"/".equals(path)||"/index.html".equals(path)){
            web.evaluateJavascript("window.dispatchEvent(new Event('paksap:navigate-back'))",null);
        }else if(web.canGoBack())web.goBack();
        else web.loadUrl(APP_URL);
    }
    @Override public void onBackPressed(){navigateBack();}
    /** Return to the Android launcher, remove only this app task, preserve storage. */
    private void exitToHome(){
        Intent home = new Intent(Intent.ACTION_MAIN);
        home.addCategory(Intent.CATEGORY_HOME);
        home.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try { startActivity(home); }
        catch (android.content.ActivityNotFoundException | SecurityException ignored) { moveTaskToBack(true); }
        finishAndRemoveTask();
    }
    // Google Maps gets an isolated WebView with no PAKSAP JavascriptInterface.
    // The authenticated chat WebView continues to reject all foreign frames.
    private static boolean mapOrigin(Uri uri){
        if(uri==null||!"https".equals(uri.getScheme())||uri.getUserInfo()!=null||(uri.getPort()!=-1&&uri.getPort()!=443))return false;
        String host=uri.getHost(),path=uri.getPath();
        return ("www.google.com".equals(host)||"maps.google.com".equals(host))&&path!=null&&("/maps".equals(path)||path.startsWith("/maps/"));
    }
    private static boolean mapCoordinates(double lat,double lng){return Double.isFinite(lat)&&Double.isFinite(lng)&&Math.abs(lat)<=90&&Math.abs(lng)<=180;}
    private static String mapUrl(double lat,double lng){
        return new Uri.Builder().scheme("https").authority("www.google.com").path("/maps").appendQueryParameter("q",String.format(java.util.Locale.US,"%.6f,%.6f",lat,lng)).appendQueryParameter("z","16").appendQueryParameter("output","embed").build().toString();
    }
    private void dismissMap(){if(mapDialog!=null)mapDialog.dismiss();}
    private void showMap(String id,double lat,double lng){
        if(!foreground||!screenCapturePage||web==null||isFinishing())return;
        dismissMap();
        WebView isolated=new WebView(this);mapWeb=isolated;mapSession=id;mapAddress=mapUrl(lat,lng);
        WebSettings settings=isolated.getSettings();settings.setJavaScriptEnabled(true);settings.setDomStorageEnabled(true);settings.setAllowFileAccess(false);settings.setAllowContentAccess(false);settings.setGeolocationEnabled(false);settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);settings.setSupportMultipleWindows(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(isolated,false);
        isolated.setWebViewClient(new WebViewClient(){
            @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request){return !mapOrigin(request.getUrl());}
        });
        isolated.setWebChromeClient(new WebChromeClient(){
            @Override public void onPermissionRequest(PermissionRequest request){request.deny();}
            @Override public void onGeolocationPermissionsShowPrompt(String origin,GeolocationPermissions.Callback callback){callback.invoke(origin,false,false);}
        });
        isolated.setLayoutParams(new android.widget.FrameLayout.LayoutParams(android.view.ViewGroup.LayoutParams.MATCH_PARENT,(int)(getResources().getDisplayMetrics().heightPixels*0.65)));
        AlertDialog shown=new AlertDialog.Builder(this).setTitle("Google Maps").setView(isolated).setPositiveButton("Close",null).create();mapDialog=shown;
        shown.setOnDismissListener(d->{
            if(mapDialog==shown){mapDialog=null;mapWeb=null;mapSession="";mapAddress="";}
            isolated.stopLoading();isolated.destroy();
            if(web!=null&&screenCapturePage)web.evaluateJavascript("window.dispatchEvent(new CustomEvent('paksap:map-closed',{detail:'"+id+"'}))",null);
        });
        shown.show();if(shown.getWindow()!=null)shown.getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE);
        isolated.loadUrl(mapAddress);
    }
    private final class MapBridge {
        @JavascriptInterface public boolean open(String id,double lat,double lng){
            if(!foreground||!screenCapturePage||id==null||!id.matches("[a-f0-9-]{36}")||!mapCoordinates(lat,lng))return false;
            runOnUiThread(()->showMap(id,lat,lng));return true;
        }
        @JavascriptInterface public boolean update(String id,double lat,double lng){
            if(!screenCapturePage||!foreground||id==null||!mapCoordinates(lat,lng))return false;
            runOnUiThread(()->{if(id.equals(mapSession)&&mapWeb!=null){String next=mapUrl(lat,lng);if(!next.equals(mapAddress)){mapAddress=next;mapWeb.loadUrl(next);}}});return true;
        }
        @JavascriptInterface public void close(String id){runOnUiThread(()->{if(id!=null&&id.equals(mapSession))dismissMap();});}
    }
    private void dismissYouTube(){if(youtubeDialog!=null)youtubeDialog.dismiss();}
    // Compatibility for older cached web clients. Their old parameter is ignored.
    private final class YouTubeBridge {
        @JavascriptInterface public boolean open(String ignored){
            if(!foreground||!screenCapturePage||!trustedPage)return false;
            runOnUiThread(()->showLiveReels());return true;
        }
    }
    // Top-level, isolated browser for the live Shorts site. No video IDs or
    // application/account bridge is present in this external browsing context.
    private void showLiveReels(){showReels(false,"dark");}
    private void showReels(boolean discovery,String theme){
        if(!foreground||!screenCapturePage||!trustedPage||web==null||isFinishing())return;
        dismissYouTube();
        final WebView player=new WebView(this);
        WebSettings settings=player.getSettings();
        settings.setJavaScriptEnabled(true);settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);settings.setAllowContentAccess(false);
        settings.setGeolocationEnabled(false);settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(false);settings.setSupportMultipleWindows(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(player,false);
        player.setWebViewClient(new WebViewClient(){
            @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request){
                if(!request.isForMainFrame())return false;
                Uri url=request.getUrl();
                if(url==null||!"https".equals(url.getScheme())||url.getUserInfo()!=null||(url.getPort()!=-1&&url.getPort()!=443))return true;
                String host=url.getHost(),path=url.getPath();
                if(discovery)return !(trusted(url)&&"/youtube-player.html".equals(path));
                if("consent.youtube.com".equals(host)||"consent.google.com".equals(host))return false;
                return !(("www.youtube.com".equals(host)||"m.youtube.com".equals(host))&&path!=null&&(path.equals("/shorts")||path.startsWith("/shorts/")));
            }
        });
        player.setWebChromeClient(new WebChromeClient(){
            @Override public void onPermissionRequest(PermissionRequest request){request.deny();}
            @Override public void onGeolocationPermissionsShowPrompt(String origin,GeolocationPermissions.Callback callback){callback.invoke(origin,false,false);}
        });
        android.widget.LinearLayout layout=new android.widget.LinearLayout(this);
        layout.setOrientation(android.widget.LinearLayout.VERTICAL);
        boolean light="light".equals(theme);
        layout.setBackgroundColor(android.graphics.Color.parseColor(light?"#FFFFFF":"#0B1422"));
        android.widget.Button close=new android.widget.Button(this);close.setText("Close Reels");close.setAllCaps(false);
        close.setTextColor(android.graphics.Color.parseColor(light?"#18549F":"#89BFFF"));
        close.setBackgroundTintList(android.content.res.ColorStateList.valueOf(android.graphics.Color.parseColor(light?"#F0F5FB":"#192B42")));
        layout.addView(close,new android.widget.LinearLayout.LayoutParams(-1,-2));
        layout.addView(player,new android.widget.LinearLayout.LayoutParams(-1,0,1));
        AlertDialog shown=new AlertDialog.Builder(this).setView(layout).create();
        youtubeDialog=shown;close.setOnClickListener(v->shown.dismiss());
        shown.setOnDismissListener(d->{if(youtubeDialog==shown)youtubeDialog=null;player.stopLoading();player.destroy();
            if(web!=null&&screenCapturePage)web.evaluateJavascript("window.dispatchEvent(new Event('paksap:reels-closed'))",null);
        });
        shown.show();
        if(shown.getWindow()!=null){shown.getWindow().setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(android.graphics.Color.BLACK));shown.getWindow().setLayout(-1,-1);shown.getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE);}
        if(discovery)player.loadUrl(APP_URL+"youtube-player.html?theme="+("light".equals(theme)?"light":"dark"));
        else player.loadUrl("https://m.youtube.com/shorts");
    }
    private final class ReelsBridge {
        @JavascriptInterface public boolean discover(String theme){
            if(!foreground||!screenCapturePage||!trustedPage)return false;
            runOnUiThread(()->showReels(true,"light".equals(theme)?"light":"dark"));return true;
        }
        @JavascriptInterface public boolean open(){
            if(!foreground||!screenCapturePage||!trustedPage)return false;
            runOnUiThread(()->showLiveReels());return true;
        }
    }
    /** Explicit exit only. The native confirmation ensures an accidental
     * bridge invocation cannot close the app or lose unsaved progress. */
    private final class AppNavigation {
        @JavascriptInterface public void exitApp(){runOnUiThread(()->{
            if(!foreground||!trustedPage||web==null||!trusted(Uri.parse(web.getUrl()==null?"":web.getUrl())))return;
            new AlertDialog.Builder(MainActivity.this).setTitle("Exit PAKSAP?")
                .setMessage("Your encrypted data stays on this device. Active calls and transfers may be interrupted.")
                .setNegativeButton("Cancel",null).setPositiveButton("Exit",(dialog,which)->exitToHome()).show();
        });}
    }
    @Override protected void onDestroy(){
        screenCapturePage=false;dismissMap();dismissYouTube();stopAllScreenCapture();stopNativeCall();
        if(Build.VERSION.SDK_INT>=33&&appBackCallback!=null){getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(appBackCallback);appBackCallback=null;}
        if(mediaRequest!=null){mediaRequest.deny();mediaRequest=null;}
        if(fileRequest!=null){fileRequest.onReceiveValue(null);fileRequest=null;}
        pendingBackup=null;pendingChatExport=null;
        if(web!=null){web.removeJavascriptInterface("PaksapBackup");web.removeJavascriptInterface("PaksapChatExport");web.removeJavascriptInterface("PaksapAlerts");web.removeJavascriptInterface("PaksapPermissions");web.removeJavascriptInterface("PaksapNavigation");web.removeJavascriptInterface("PaksapMaps");web.removeJavascriptInterface("PaksapYouTube");web.removeJavascriptInterface("PaksapReels");web.removeJavascriptInterface("PaksapOngoingCall");web.destroy();web=null;}
        super.onDestroy();
    }
}
