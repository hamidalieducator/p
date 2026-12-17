package com.paksap.app;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.util.ArrayList;
import java.util.List;

/** Standalone PAKSAP activity. The trusted HTTPS application is rendered inside
 * this process; opening PAKSAP never launches Chrome or finishes the activity. */
public class MainActivity extends Activity {
    private static final String HOST = "paksap-production.up.railway.app";
    private static final String APP_URL = "https://" + HOST + "/";
    private static final int MEDIA_REQUEST = 120;
    private static final int FILE_REQUEST = 121;
    private WebView web;
    private PermissionRequest mediaRequest;
    private ValueCallback<Uri[]> fileRequest;

    private boolean trusted(Uri url) {
        return url != null && "https".equals(url.getScheme()) && HOST.equalsIgnoreCase(url.getHost()) &&
                (url.getPort() == -1 || url.getPort() == 443) && url.getUserInfo() == null;
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        web = new WebView(this);
        setContentView(web);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setUserAgentString(settings.getUserAgentString() + " PAKSAPAndroid/2");
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web,false);
        WebView.setWebContentsDebuggingEnabled(false);
        web.setWebViewClient(new WebViewClient() {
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
            @Override public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(()->{
                    if (!trusted(request.getOrigin()) || !trusted(Uri.parse(web.getUrl() == null ? "" : web.getUrl()))) { request.deny();return; }
                    if (mediaRequest != null) {request.deny();return;}
                    List<String> needed = new ArrayList<>();
                    for (String resource : request.getResources()) {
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
                if (!trusted(Uri.parse(view.getUrl()==null?"":view.getUrl()))) return false;
                if (fileRequest!=null) fileRequest.onReceiveValue(null);
                fileRequest=callback;
                try { startActivityForResult(params.createIntent(),FILE_REQUEST);return true; }
                catch(Exception error){fileRequest.onReceiveValue(null);fileRequest=null;return false;}
            }
        });
        if (state==null || web.restoreState(state)==null) web.loadUrl(APP_URL);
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
        if(trusted(request.getOrigin())&&!permitted.isEmpty()) request.grant(permitted.toArray(new String[0]));else request.deny();
    }
    @Override public void onRequestPermissionsResult(int requestCode,String[] permissions,int[] results){
        super.onRequestPermissionsResult(requestCode,permissions,results);
        if(requestCode==MEDIA_REQUEST)completeMediaPermission();
    }
    @Override protected void onActivityResult(int requestCode,int resultCode,Intent data){
        super.onActivityResult(requestCode,resultCode,data);
        if(requestCode==FILE_REQUEST&&fileRequest!=null){
            ValueCallback<Uri[]> callback=fileRequest;fileRequest=null;
            callback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode,data));
        }
    }
    @Override protected void onSaveInstanceState(Bundle state){if(web!=null)web.saveState(state);super.onSaveInstanceState(state);}
    @Override public void onBackPressed(){if(web!=null&&web.canGoBack())web.goBack();else super.onBackPressed();}
    @Override protected void onDestroy(){
        if(mediaRequest!=null){mediaRequest.deny();mediaRequest=null;}
        if(fileRequest!=null){fileRequest.onReceiveValue(null);fileRequest=null;}
        if(web!=null){web.destroy();web=null;}
        super.onDestroy();
    }
}
