package com.mycellios.android;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ShortcutInfo;
import android.content.pm.ShortcutManager;
import android.graphics.drawable.Icon;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.view.View;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.webkit.*;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import androidx.webkit.ServiceWorkerControllerCompat;
import androidx.webkit.ServiceWorkerClientCompat;
import org.json.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;

/** Android owns permissions and speech; the packaged web app owns every product screen. */
public class MainActivity extends Activity {
  private static final String HOME="https://www.mycellios.com/agent/app", ACTION="com.mycellios.android.DICTATE";
  private final Handler handler=new Handler(Looper.getMainLooper());
  private final Set<String> assets=new HashSet<>();
  private WebView web;
  private NativeAppLock appLock;
  private boolean bootstrapped;
  private JavaScriptReplyProxy page;
  private SpeechRecognizer speech;
  private String captureId, partial="", captureLanguage;
  private boolean endpoint;
  private long shortcutUntil, captureDeadline;
  private boolean foreground, awaitingPermission, permissionReady, chatReady;
  private ValueCallback<Uri[]> files;
  private Uri[] pickedFiles;
  private boolean pickerReturned;
  private final MicrophonePrompt<PermissionRequest> webPermission = new MicrophonePrompt<>();
  // One pending page request for the position, answered after Android's location permission.
  private GeolocationPermissions.Callback locationCallback;
  private String locationOrigin;
  private String pushRequest,pushAccount,pendingNotification,pendingNotificationOwner;
  private long pushEpoch;
  private final java.util.concurrent.ExecutorService pushExecutor=java.util.concurrent.Executors.newSingleThreadExecutor();
  // One share from the share sheet, held in memory until the chat page pulls it or it expires.
  private static final class PendingShare { String id,title="",text="";final List<String> names=new ArrayList<>(),types=new ArrayList<>();final List<byte[]> bytes=new ArrayList<>();long until;boolean offered; }
  private PendingShare share;
  private final java.util.concurrent.ExecutorService shareExecutor=java.util.concurrent.Executors.newSingleThreadExecutor();

  @Override public void onCreate(Bundle state) {
    super.onCreate(state);
    NativePush.initialize(this);
    getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
    web=new WebView(this);
    int background=getColor(R.color.mycellios_window_background);
    FrameLayout frame=new FrameLayout(this);frame.setBackgroundColor(background);
    frame.addView(web,new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT,FrameLayout.LayoutParams.MATCH_PARENT));
    // WebView padding does not resize its HTML viewport. Reserve real parent space.
    if(android.os.Build.VERSION.SDK_INT>=30)getWindow().setDecorFitsSystemWindows(false);
    int systemUi=View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION;
    if(getResources().getBoolean(R.bool.mycellios_light_system_bars))systemUi|=View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
    getWindow().getDecorView().setSystemUiVisibility(systemUi);
    frame.setOnApplyWindowInsetsListener((view,insets)->{
      if(android.os.Build.VERSION.SDK_INT>=30){android.graphics.Insets system=insets.getInsets(android.view.WindowInsets.Type.systemBars() | android.view.WindowInsets.Type.displayCutout() | android.view.WindowInsets.Type.ime());view.setPadding(system.left,system.top,system.right,system.bottom);return android.view.WindowInsets.CONSUMED;}
      view.setPadding(insets.getSystemWindowInsetLeft(),insets.getSystemWindowInsetTop(),insets.getSystemWindowInsetRight(),insets.getSystemWindowInsetBottom());return insets.consumeSystemWindowInsets();
    });
    web.setBackgroundColor(background);
    WebSettings s=web.getSettings();s.setJavaScriptEnabled(true);s.setDomStorageEnabled(true);
    s.setAllowFileAccess(false);s.setAllowContentAccess(false);s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
    s.setMediaPlaybackRequiresUserGesture(true);
    // The chat's location card reads the position once on a tap; the prompt below admits only
    // packaged chat routes on the first-party origin and never remembers the grant.
    s.setGeolocationEnabled(true);
    CookieManager.getInstance().setAcceptCookie(true);CookieManager.getInstance().setAcceptThirdPartyCookies(web,false);
    WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
    try {
      JSONArray manifest=new JSONArray(new String(readAsset("web-files.json"),StandardCharsets.UTF_8));
      for(int i=0;i<manifest.length();i++)assets.add(manifest.getString(i));
    } catch(Exception e) { fatal("The app package is incomplete. Download Mycellios again.");return; }
    if(!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
      fatal("Update Android System WebView or Chrome to use Mycellios.");return;
    }
    // App mode requires Digital Asset Links. Leave email sign-in available on older providers.
    try {
      if (android.os.Build.VERSION.SDK_INT >= 28 && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_AUTHENTICATION)) {
        WebSettingsCompat.setWebAuthenticationSupport(s, WebSettingsCompat.WEB_AUTHENTICATION_SUPPORT_FOR_APP);
      }
    } catch (RuntimeException ignored) {
      // A provider may reject the optional setting. The page detects WebAuthn support itself.
    }
    if(WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_SHOULD_INTERCEPT_REQUEST)) {
      ServiceWorkerControllerCompat.getInstance().setServiceWorkerClient(new ServiceWorkerClientCompat(){
        @Override public WebResourceResponse shouldInterceptRequest(WebResourceRequest request){return NavigationPolicy.blockedWorker(request.getUrl().toString())?blockedWorker():null;}
      });
    }
    appLock = new NativeAppLock(this, frame, web, this::resumeUnlockedApp);
    WebViewCompat.addWebMessageListener(web,"MycelliosNative",Collections.singleton("https://www.mycellios.com"),(view,message,origin,mainFrame,reply)->{
      if(!mainFrame || !NavigationPolicy.trustedOrigin(origin.toString()) || !NavigationPolicy.appRoute(web.getUrl()))return;
      String data=message.getData();if(data==null || data.length()>66560)return;
      try {
        JSONObject msg=new JSONObject(data);String type=msg.optString("type"),id=msg.optString("id");
        if(data.length()>4096 && !type.equals("notification-avatar"))return;
        if(type.equals("ready")){page=reply;dispatchNotification();return;}
        if(type.equals("chat-ready")){page=reply;chatReady=true;dispatchShortcut();dispatchShare();return;}
        if(type.equals("chat-not-ready")){chatReady=false;finishSpeech();return;}
        if (appLock.locked()) return;
        if (type.equals("notification-chat-read")) {
          NativePush.markChatRead(this, msg);
          return;
        }
        if ((type.equals("app-lock-status") || type.equals("app-lock-set")) && foreground && id.matches("[a-zA-Z0-9-]{1,64}")) {
          if (type.equals("app-lock-status")) replyAppLock(reply, id, true);
          else if (msg.opt("enabled") instanceof Integer && (msg.getInt("enabled") == 0 || msg.getInt("enabled") == 1))
            appLock.change(msg.getInt("enabled") == 1, confirmed -> replyAppLock(reply, id, confirmed));
          return;
        }
        if(type.startsWith("notification-") && id.matches("[a-zA-Z0-9-]{1,64}")){
          page=reply;if((foreground || type.equals("notification-clear") || type.equals("notification-status") || type.equals("notification-preferences")) && web.getUrl()!=null && URIpath(web.getUrl()).startsWith("/agent/app"))handlePush(type,id,msg);return;
        }
        if(type.equals("share-read") || type.equals("share-done")){
          if(NavigationPolicy.mayRecord(web.getUrl())){page=reply;handleShare(type,id,msg);}return;
        }
        if(!NavigationPolicy.mayRecord(web.getUrl()) || !id.matches("[a-zA-Z0-9-]{1,64}"))return;
        page=reply;
        if(type.equals("start") && !foreground){emit("error",id,null,"Return to the app to resume dictation.");return;}
        if(type.equals("start") && foreground){
          if(captureId!=null)return;
          endpoint=msg.optBoolean("endpoint",false);
          captureLanguage=SpeechCapture.language(msg.optString("language",""),
              getResources().getConfiguration().getLocales().get(0).toLanguageTag());
          captureId=id;partial="";captureDeadline=android.os.SystemClock.elapsedRealtime()+30000;
          if(checkSelfPermission(Manifest.permission.RECORD_AUDIO)!=PackageManager.PERMISSION_GRANTED){awaitingPermission=true;requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO},1);String owner=id;handler.postDelayed(()->{if(awaitingPermission && owner.equals(captureId))finishSpeech();},30000);}
          else startSpeech();
        } else if(id.equals(captureId) && type.equals("finish")){
          if(speech==null){finishSpeech();return;}
          speech.stopListening();String expected=id;
          handler.postDelayed(()->{if(expected.equals(captureId))finishSpeech();},1800);
        } else if(id.equals(captureId) && type.equals("cancel"))stopSpeech();
      }catch(JSONException ignored){}
    });
    web.setWebViewClient(new WebViewClient(){
      @Override public void onPageStarted(WebView v,String url,android.graphics.Bitmap icon){denyWebMicrophone();page=null;chatReady=false;stopSpeech();cancelFilePicker();if(share!=null)share.offered=false;}
      @Override public boolean shouldOverrideUrlLoading(WebView v,WebResourceRequest request){
        if(!request.isForMainFrame())return false;
        String url=request.getUrl().toString();
        if(NavigationPolicy.trustedOrigin(url))return false;
        stopSpeech();page=null;
        if("https".equals(request.getUrl().getScheme()))openExternal(request.getUrl());
        return true;
      }
      @Override public WebResourceResponse shouldInterceptRequest(WebView v,WebResourceRequest request){
        String url=request.getUrl().toString();
        // shouldOverrideUrlLoading is not called for POST navigations.
        if(!NavigationPolicy.trustedOrigin(url))return request.isForMainFrame()
          ? new WebResourceResponse("text/plain","UTF-8",403,"Forbidden",Collections.emptyMap(),new ByteArrayInputStream(new byte[0]))
          : null;
        if(NavigationPolicy.blockedWorker(url))return blockedWorker();
        if(request.isForMainFrame() && NavigationPolicy.BOOTSTRAP.equals(url)){
          // This document is outside /agent/, so a prior PWA worker cannot replace it.
          // Unregister only this app profile's disposable Agent transport, not cookies/storage.
          String html="<!doctype html><meta charset=utf-8><title>Mycellios</title><script>"
            +"(async()=>{try{if('serviceWorker'in navigator){const r=await navigator.serviceWorker.getRegistrations();await Promise.all(r.filter(x=>new URL(x.scope).origin===location.origin&&new URL(x.scope).pathname.startsWith('/agent/')).map(x=>x.unregister()));}}catch(e){}location.replace('/agent/app');})()"
            +"</script>";
          return new WebResourceResponse("text/html","UTF-8",200,"OK",responseHeaders(),new ByteArrayInputStream(html.getBytes(StandardCharsets.UTF_8)));
        }
        String path=request.getUrl().getEncodedPath();
        String relative=path==null?"":path.startsWith("/agent/")?path.substring(7):path.startsWith("/")?path.substring(1):"";
        if(request.isForMainFrame() && NavigationPolicy.appRoute(url))relative="index.html";
        if(!assets.contains(relative))return null;
        try {
          String mime=relative.endsWith(".js")?"text/javascript":relative.endsWith(".css")?"text/css":relative.endsWith(".html")?"text/html":relative.endsWith(".json")?"application/json":relative.endsWith(".woff2")?"font/woff2":relative.endsWith(".svg")?"image/svg+xml":relative.endsWith(".webp")?"image/webp":relative.endsWith(".png")?"image/png":java.net.URLConnection.guessContentTypeFromName(relative);
          return new WebResourceResponse(mime==null?"application/octet-stream":mime,"UTF-8",200,"OK",responseHeaders(),getAssets().open("web/"+relative));
        }catch(IOException e){return new WebResourceResponse("text/plain","UTF-8",404,"Not found",Collections.emptyMap(),new ByteArrayInputStream(new byte[0]));}
      }
      @Override public void onReceivedSslError(WebView v,android.webkit.SslErrorHandler h,android.net.http.SslError error){h.cancel();}
      @Override public void onReceivedError(WebView v,WebResourceRequest req,WebResourceError error){
        if(req.isForMainFrame() && canInteract())new AlertDialog.Builder(MainActivity.this).setMessage("Could not connect to Mycellios. Check your connection and try again.").setPositiveButton("Try again",(d,w)->web.reload()).setNegativeButton("Close",null).show();
      }
    });
    web.setWebChromeClient(new WebChromeClient(){
      @Override public void onPermissionRequest(PermissionRequest request){runOnUiThread(()->{
        if(!canInteract() || !NavigationPolicy.mayRecord(web.getUrl()) || !NavigationPolicy.trustedOrigin(request.getOrigin().toString()) || !Arrays.equals(request.getResources(),new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE})){request.deny();return;}
        if(checkSelfPermission(Manifest.permission.RECORD_AUDIO)==PackageManager.PERMISSION_GRANTED)request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
        else if(webPermission.begin(request))requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO},2);
        else request.deny();
      });}
      @Override public void onPermissionRequestCanceled(PermissionRequest request){webPermission.cancel(request);}
      @Override public void onGeolocationPermissionsShowPrompt(String origin,GeolocationPermissions.Callback callback){runOnUiThread(()->{
        if(!canInteract() || !NavigationPolicy.mayLocate(web.getUrl()) || !NavigationPolicy.trustedOrigin(origin)){callback.invoke(origin,false,false);return;}
        if(hasLocationPermission()){callback.invoke(origin,true,false);return;}
        if(locationCallback!=null)locationCallback.invoke(locationOrigin,false,false);
        locationCallback=callback;locationOrigin=origin;
        requestPermissions(new String[]{Manifest.permission.ACCESS_COARSE_LOCATION,Manifest.permission.ACCESS_FINE_LOCATION},5);
      });}
      @Override public void onGeolocationPermissionsHidePrompt(){locationCallback=null;locationOrigin=null;}
      @Override public boolean onShowFileChooser(WebView v,ValueCallback<Uri[]> result,FileChooserParams params){
        if(!canInteract() || !NavigationPolicy.mayRecord(web.getUrl()))return false;
        cancelFilePicker();files=result;
        try{startActivityForResult(params.createIntent(),3);}catch(Exception e){files.onReceiveValue(null);files=null;}return true;
      }
    });
    web.setDownloadListener((url,agent,disposition,mime,length)->{if(NavigationPolicy.trustedOrigin(url))openExternal(Uri.parse(url));});
    setContentView(frame);frame.requestApplyInsets();publishShortcut();consumeIntent(getIntent());

  }
  private WebResourceResponse blockedWorker(){return new WebResourceResponse("text/javascript","UTF-8",410,"Gone",responseHeaders(),new ByteArrayInputStream(new byte[0]));}
  private byte[] readAsset(String name) throws IOException {try(InputStream input=getAssets().open(name);ByteArrayOutputStream output=new ByteArrayOutputStream()){byte[] buffer=new byte[8192];int count;while((count=input.read(buffer))!=-1)output.write(buffer,0,count);return output.toByteArray();}}
  private Map<String,String> responseHeaders(){
    Map<String,String> headers=new HashMap<>();
    headers.put("Permissions-Policy","publickey-credentials-create=(self), publickey-credentials-get=(self)");
    headers.put("Cache-Control","no-store");
    headers.put("X-Content-Type-Options","nosniff");
    return headers;
  }
  private void openExternal(Uri uri){if(!canInteract())return;try{startActivity(new Intent(Intent.ACTION_VIEW,uri).addCategory(Intent.CATEGORY_BROWSABLE));}catch(Exception ignored){}}
  private void fatal(String message){new AlertDialog.Builder(this).setMessage(message).setPositiveButton("Close",(d,w)->finish()).show();}
  private void publishShortcut(){
    boolean es=getResources().getConfiguration().getLocales().get(0).getLanguage().equals("es");
    Intent intent=new Intent(this,MainActivity.class).setAction(ACTION).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP|Intent.FLAG_ACTIVITY_CLEAR_TOP);
    getSystemService(ShortcutManager.class).setDynamicShortcuts(Collections.singletonList(new ShortcutInfo.Builder(this,"dictate").setShortLabel(es?"Dictar":"Dictate").setLongLabel(es?"Dictar a un Mico":"Dictate to a Mico").setIcon(Icon.createWithResource(this,com.mycellios.android.R.drawable.ic_mycellios)).setIntent(intent).build()));
  }
  private void consumeIntent(Intent intent){
    if(NativePush.CLICK.equals(intent.getAction())){
      String url=intent.getStringExtra(NativePush.URL),owner=intent.getStringExtra(NativePush.OWNER);
      if((intent.getFlags()&Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY)==0 && owner!=null && owner.equals(NativePush.owner(this)) && NotificationPolicy.clickTarget(url)){pendingNotification=url;pendingNotificationOwner=owner;dispatchNotification();}
      intent.setAction(Intent.ACTION_MAIN);intent.removeExtra(NativePush.URL);intent.removeExtra(NativePush.OWNER);return;
    }
    if(SharePolicy.shareAction(intent.getAction())){
      if((intent.getFlags()&Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY)==0)readShare(intent);
      intent.setAction(Intent.ACTION_MAIN);intent.replaceExtras(new Bundle());intent.setClipData(null);return;
    }
    if(ACTION.equals(intent.getAction()) && (intent.getFlags()&Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY)==0){shortcutUntil=android.os.SystemClock.elapsedRealtime()+30000;intent.setAction(Intent.ACTION_MAIN);dispatchShortcut();}
  }
  @SuppressWarnings("deprecation")
  private void readShare(Intent intent){
    final String title=SharePolicy.boundText(intent.getCharSequenceExtra(Intent.EXTRA_SUBJECT),SharePolicy.TITLE_MAX),text=SharePolicy.boundText(intent.getCharSequenceExtra(Intent.EXTRA_TEXT));
    final List<Uri> uris=new ArrayList<>();
    if(Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())){ArrayList<Uri> list=intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);if(list!=null)uris.addAll(list);}
    else{Uri one=intent.getParcelableExtra(Intent.EXTRA_STREAM);if(one!=null)uris.add(one);}
    android.content.ClipData clip=intent.getClipData();
    if(uris.isEmpty() && clip!=null)for(int i=0;i<clip.getItemCount();i++)if(clip.getItemAt(i).getUri()!=null)uris.add(clip.getItemAt(i).getUri());
    final PendingShare next=new PendingShare();next.id=UUID.randomUUID().toString();next.title=title;next.text=text;
    final android.content.ContentResolver resolver=getContentResolver();final String own=getPackageName();
    shareExecutor.execute(()->{
      long total=0;
      for(Uri uri:uris){
        if(next.bytes.size()>=SharePolicy.MAX_FILES)break;
        if(!SharePolicy.readableUri(uri.getScheme(),uri.getAuthority(),own))continue;
        try{
          String name=null;
          try(android.database.Cursor cursor=resolver.query(uri,new String[]{android.provider.OpenableColumns.DISPLAY_NAME},null,null,null)){if(cursor!=null && cursor.moveToFirst())name=cursor.getString(0);}
          name=SharePolicy.fileName(name);
          String mime=SharePolicy.mimeType(resolver.getType(uri),name);if(mime==null)continue;
          long room=Math.min(SharePolicy.FILE_MAX_BYTES,SharePolicy.TOTAL_MAX_BYTES-total);
          byte[] data;
          try(InputStream input=resolver.openInputStream(uri);ByteArrayOutputStream output=new ByteArrayOutputStream()){
            if(input==null)continue;byte[] buffer=new byte[8192];int count;long read=0;
            while((count=input.read(buffer))!=-1){read+=count;if(read>room)break;output.write(buffer,0,count);}
            if(read>room)continue;data=output.toByteArray();
          }
          total+=data.length;next.names.add(name);next.types.add(mime);next.bytes.add(data);
        }catch(Exception ignored){}
      }
      if(next.title.isEmpty() && next.text.isEmpty() && next.bytes.isEmpty())return;
      handler.post(()->{share=next;share.until=android.os.SystemClock.elapsedRealtime()+SharePolicy.TTL_MS;dispatchShare();});
    });
  }
  private void dispatchShare(){
    if(share!=null && share.until<android.os.SystemClock.elapsedRealtime())share=null;
    if(share==null || share.offered || !canInteract() || !chatReady || page==null || !NavigationPolicy.mayRecord(web.getUrl()))return;
    try{
      JSONArray files=new JSONArray();
      for(int i=0;i<share.bytes.size();i++)files.put(new JSONObject().put("name",share.names.get(i)).put("type",share.types.get(i)).put("size",share.bytes.get(i).length));
      // The page drops messages above 64 KiB: shorten unusually escaped text until the offer fits.
      String text=share.text,meta;
      do{meta=new JSONObject().put("title",share.title).put("text",text).put("files",files).toString();text=text.substring(0,text.length()/2);}
      while(meta.length()>SharePolicy.MESSAGE_MAX && !text.isEmpty());
      if(meta.length()>SharePolicy.MESSAGE_MAX)return;
      share.offered=true;emit("share",share.id,meta,null);
    }catch(JSONException ignored){}
  }
  /** The page pulls bytes in bounded chunks; only the offered share id and aligned offsets are served. */
  private void handleShare(String type,String id,JSONObject msg){
    String owner=msg.optString("share");
    if(share!=null && share.until<android.os.SystemClock.elapsedRealtime())share=null;
    boolean current=share!=null && SharePolicy.shareId(owner) && owner.equals(share.id);
    if(type.equals("share-done")){if(current)share=null;return;}
    if(!id.matches("[a-zA-Z0-9-]{1,64}"))return;
    int file=msg.optInt("file",-1);
    String chunk=current && file>=0 && file<share.bytes.size()?SharePolicy.chunk(share.bytes.get(file),msg.optLong("offset",-1)):null;
    if(chunk==null)emit("error",id,null,"The shared file is no longer available. Share it again.");
    else emit("share-data",id,chunk,null);
  }
  private void dispatchShortcut(){if(canInteract() && chatReady && page!=null && NavigationPolicy.mayRecord(web.getUrl()) && shortcutUntil>android.os.SystemClock.elapsedRealtime()){shortcutUntil=0;emit("dictate",null,null,null);}}
  private String URIpath(String url){try{return java.net.URI.create(url).getRawPath();}catch(Exception e){return "";}}
  private void dispatchNotification(){
    if(!canInteract() || page==null || pendingNotification==null || !NavigationPolicy.appRoute(web.getUrl()))return;
    String url=pendingNotification;pendingNotification=null;
    if(pendingNotificationOwner!=null && pendingNotificationOwner.equals(NativePush.owner(this)) && NotificationPolicy.clickTarget(url))web.loadUrl(url);
    pendingNotificationOwner=null;
  }
  private void pushStatus(String id,String account){
    try {
      // A signed-in web account change invalidates the previous native binding and
      // any registration still in flight before another account can see its alerts.
      if(!account.isEmpty() && !NativePush.owner(this).isEmpty() && !account.equals(NativePush.owner(this)))NativePush.clear(this);
      boolean asked=getSharedPreferences("mycellios-native-push",MODE_PRIVATE).getBoolean("asked",false);
      String permission=NativePush.allowed(this)?"granted":asked && android.os.Build.VERSION.SDK_INT>=33 && !shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS)?"denied":"default";
      emit("notification-result",id,new JSONObject().put("supported",true).put("configured",NativePush.configured()).put("permission",permission).put("epoch",NativePush.epoch(this)).put("registered",!account.isEmpty()&&account.equals(NativePush.owner(this))).toString(),null);
    }catch(Exception ignored){}
  }
  private void handlePush(String type,String id,JSONObject msg){
    String account=msg.optString("accountId","");
    try {
      if(type.equals("notification-status")){pushStatus(id,account);return;}
      if(type.equals("notification-settings")){startActivity(new Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(android.provider.Settings.EXTRA_APP_PACKAGE,getPackageName()));emit("notification-result",id,"{}",null);return;}
      if(type.equals("notification-clear")){if(!account.isEmpty() && !account.equals(NativePush.owner(this))){pushStatus(id,account);return;}pushRequest=null;NativePush.clear(this);emit("notification-result",id,"{}",null);return;}
      if(type.equals("notification-preferences")){if(!account.equals(NativePush.owner(this))){pushStatus(id,account);return;}NativePush.preferences(this,msg);emit("notification-result",id,"{}",null);return;}
      if(type.equals("notification-test")){if(!account.equals(NativePush.owner(this)))throw new Exception();NativePush.test(this);emit("notification-result",id,"{}",null);return;}
      if(!account.matches("[a-zA-Z0-9_-]{1,160}"))throw new Exception();
      if (type.equals("notification-avatar")) {
        pushExecutor.execute(() -> {
          NativePush.saveAvatar(getApplicationContext(), msg);
          handler.post(() -> emit("notification-result", id, "{}", null));
        });
        return;
      }
      if(type.equals("notification-refresh")){if(account.equals(NativePush.owner(this)))NativePush.scheduleRefresh(this);pushStatus(id,account);return;}
      if(!type.equals("notification-enable"))return;
      if(!NativePush.configured()){emit("error",id,null,"Firebase is not configured in this Android build.");return;}
      if(pushRequest!=null){emit("error",id,null,"A notification request is already running.");return;}
      pushRequest=id;pushAccount=account;pushEpoch=NativePush.begin(this,account);
      if(android.os.Build.VERSION.SDK_INT>=33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED){
        getSharedPreferences("mycellios-native-push",MODE_PRIVATE).edit().putBoolean("asked",true).apply();
        requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},4);
      }else finishPushPermission();
    }catch(Exception e){emit("error",id,null,"Could not update Android notifications.");}
  }
  private void finishPushPermission(){
    final String id=pushRequest,account=pushAccount;final long epoch=pushEpoch;
    if(id==null)return;
    if(!NativePush.allowed(this)){pushRequest=null;emit("error",id,null,"Allow notifications in Android Settings, then try again.");return;}
    pushExecutor.execute(()->{
      String error=null;
      try{if(!NativePush.register(getApplicationContext(),account,epoch))error="The account changed. Open notifications settings again.";}
      catch(SecurityException e){error="Sign in again before enabling notifications.";}
      catch(Exception e){error="Could not register Android push. Check the server configuration and your connection.";}
      final String result=error;handler.post(()->{if(!id.equals(pushRequest))return;pushRequest=null;if(result!=null)emit("error",id,null,result);else pushStatus(id,account);});
    });
  }
  private void emit(String type,String id,String text,String error){
    if(appLock.locked() || page==null || !NavigationPolicy.appRoute(web.getUrl()))return;
    try{JSONObject msg=new JSONObject().put("type",type);if(id!=null)msg.put("id",id);if(text!=null)msg.put("text",text);if(error!=null)msg.put("error",error);page.postMessage(msg.toString());}catch(Exception ignored){}
  }
  private void startSpeech(){
    if(captureId==null || !canInteract() || !NavigationPolicy.mayRecord(web.getUrl())){stopSpeech();return;}
    permissionReady=false;if(speech!=null)return;
    if(!SpeechRecognizer.isRecognitionAvailable(this)){speechError("Speech recognition is unavailable. Install or enable your Android speech service.");return;}
    String owner=captureId;
    speech=SpeechRecognizer.createSpeechRecognizer(this);
    speech.setRecognitionListener(new RecognitionListener(){
      boolean current(){return owner.equals(captureId);}
      public void onReadyForSpeech(Bundle b){if(current()){web.setKeepScreenOn(true);emit("listening",owner,null,null);}}
      public void onBeginningOfSpeech(){if(current())emit("speech",owner,null,null);} public void onRmsChanged(float value){} public void onBufferReceived(byte[] b){} public void onEndOfSpeech(){}
      public void onError(int error){if(current()){if(error==SpeechRecognizer.ERROR_NO_MATCH || error==SpeechRecognizer.ERROR_SPEECH_TIMEOUT)recognitionEnded(false);else speechError(error==SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS?"Microphone permission is required. Enable it in Android Settings.":"Speech recognition stopped. Check your connection and try again.");}}
      public void onPartialResults(Bundle b){if(current()){readTranscript(b);emit("partial",captureId,partial,null);}}
      public void onResults(Bundle b){if(current()){if(endpoint)partial="";readTranscript(b);recognitionEnded(true);}}
      public void onEvent(int event,Bundle b){}
    });
    Intent intent=new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL,RecognizerIntent.LANGUAGE_MODEL_FREE_FORM).putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS,true).putExtra(RecognizerIntent.EXTRA_LANGUAGE,captureLanguage).putExtra(RecognizerIntent.EXTRA_MAX_RESULTS,1);
    try{speech.startListening(intent);}catch(Exception e){speechError("Could not start the microphone. Try again.");}
  }
  private void readTranscript(Bundle b){ArrayList<String> values=b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);if(values!=null && !values.isEmpty())partial=values.get(0).substring(0,Math.min(32000,values.get(0).length()));}
  private void recognitionEnded(boolean confirmed){
    if(SpeechCapture.shouldRelisten(endpoint,confirmed,partial)){
      String owner=captureId;
      stopSpeech();
      emit("silence",owner,null,null);
    } else completeSpeech();
  }
  private void finishSpeech(){
    if(captureId==null)return;
    if(endpoint){speechError("Voice interrupted. Start talking again.");return;}
    completeSpeech();
  }
  private void completeSpeech(){
    String id=captureId,text=partial;
    stopSpeech();
    emit("final",id,text,null);
  }
  private void speechError(String message){String id=captureId;stopSpeech();emit("error",id,null,message);}
  private void stopSpeech(){captureId=null;partial="";permissionReady=false;awaitingPermission=false;if(web!=null)web.setKeepScreenOn(false);if(speech!=null){speech.cancel();speech.destroy();speech=null;}}
  @Override protected void onNewIntent(Intent intent){super.onNewIntent(intent);setIntent(intent);consumeIntent(intent);}
  @Override protected void onResume() {
    super.onResume();
    foreground = true;
    if (appLock != null) appLock.foreground();
    resumeUnlockedApp();
  }

  private boolean canInteract() {
    return foreground && appLock != null && !appLock.locked();
  }

  private void resumeUnlockedApp() {
    if (!canInteract()) return;
    NativePush.foreground(this, true);
    NativePush.scheduleRefresh(this);
    if (!bootstrapped) {
      bootstrapped = true;
      // Cross the worker-free bootstrap on a fresh start only after device authentication.
      web.loadUrl(NavigationPolicy.BOOTSTRAP);
    }
    web.onResume();
    finishWebMicrophone();
    finishFilePicker();
    dispatchNotification();
    if (permissionReady) {
      permissionReady = false;
      if (captureId != null && captureDeadline > android.os.SystemClock.elapsedRealtime()) startSpeech();
      else finishSpeech();
    }
    dispatchShortcut();
    dispatchShare();
  }

  private void replyAppLock(JavaScriptReplyProxy reply, String id, boolean confirmed) {
    try {
      JSONObject status = new JSONObject().put("enabled", appLock.enabled())
          .put("available", appLock.deviceSecure()).put("confirmed", confirmed);
      reply.postMessage(new JSONObject().put("id", id).put("type", "app-lock-result")
          .put("text", status.toString()).toString());
    } catch (Exception ignored) { /* The settings page may have been closed. */ }
  }

  private void denyWebMicrophone() {
    PermissionRequest request = webPermission.clear();
    if (request != null) request.deny();
  }

  private void finishWebMicrophone() {
    PermissionRequest request = webPermission.takeReady(canInteract());
    if (request == null) return;
    if (NavigationPolicy.mayRecord(web.getUrl()) && NavigationPolicy.trustedOrigin(request.getOrigin().toString())
        && checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED)
      request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
    else request.deny();
  }

  @Override protected void onStop() {
    denyWebMicrophone();
    if (appLock != null) appLock.background();
    super.onStop();
  }
  @Override protected void onPause(){foreground=false;NativePush.foreground(this, false);if(!awaitingPermission)finishSpeech();if(web!=null){CookieManager.getInstance().flush();web.onPause();}super.onPause();}
  @Override protected void onDestroy(){denyWebMicrophone();if(appLock!=null)appLock.destroy();pushRequest=null;pushExecutor.shutdownNow();shareExecutor.shutdownNow();share=null;NativePush.foreground(this, false);stopSpeech();if(web!=null){web.removeAllViews();web.destroy();}super.onDestroy();}
  @Override protected void onSaveInstanceState(Bundle state){super.onSaveInstanceState(state);web.saveState(state);}
  @Override public void onBackPressed(){if(appLock!=null && appLock.locked()){super.onBackPressed();return;}if(captureId!=null){finishSpeech();return;}if(web.canGoBack())web.goBack();else super.onBackPressed();}
  private boolean hasLocationPermission(){
    return checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)==PackageManager.PERMISSION_GRANTED || checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)==PackageManager.PERMISSION_GRANTED;
  }
  // The permission dialog pauses the activity, so the route check stands in for foreground here.
  private void finishLocationPermission(){
    if(locationCallback==null)return;
    locationCallback.invoke(locationOrigin,!appLock.locked() && hasLocationPermission() && NavigationPolicy.mayLocate(web.getUrl()),false);
    locationCallback=null;locationOrigin=null;
  }
  @Override public void onRequestPermissionsResult(int request,String[] permissions,int[] grants){super.onRequestPermissionsResult(request,permissions,grants);if(request==4){finishPushPermission();return;}if(request==5){finishLocationPermission();return;}awaitingPermission=false;
    boolean granted=grants.length>0 && grants[0]==PackageManager.PERMISSION_GRANTED;
    if(request==1 && captureId!=null){if(granted){if(foreground)startSpeech();else permissionReady=true;}else speechError("Microphone permission is required. Try again after allowing it.");}
    if(request==2){
      if(!granted) denyWebMicrophone();
      else { webPermission.granted(); finishWebMicrophone(); }
    }
  }
  @Override protected void onActivityResult(int request, int result, Intent intent) {
    super.onActivityResult(request, result, intent);
    if (request == NativeAppLock.CREDENTIAL_REQUEST && appLock != null) {
      appLock.credentialResult(result);
    } else if (request == 3 && files != null) {
      pickedFiles = WebChromeClient.FileChooserParams.parseResult(result, intent);
      pickerReturned = true;
      finishFilePicker();
    }
  }

  private void cancelFilePicker() {
    ValueCallback<Uri[]> callback = files;
    files = null;
    pickedFiles = null;
    pickerReturned = false;
    if (callback != null) callback.onReceiveValue(null);
  }

  private void finishFilePicker() {
    if (!canInteract() || !pickerReturned || files == null) return;
    ValueCallback<Uri[]> callback = files;
    Uri[] result = NavigationPolicy.mayRecord(web.getUrl()) ? pickedFiles : null;
    files = null;
    pickedFiles = null;
    pickerReturned = false;
    callback.onReceiveValue(result);
  }
}
