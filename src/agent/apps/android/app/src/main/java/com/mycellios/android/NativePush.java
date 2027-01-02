package com.mycellios.android;

import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.service.notification.StatusBarNotification;
import android.webkit.CookieManager;
import com.google.firebase.FirebaseApp;
import com.google.firebase.FirebaseOptions;
import com.google.firebase.messaging.FirebaseMessaging;
import com.google.android.gms.tasks.Tasks;
import androidx.work.*;
import androidx.core.app.NotificationCompat;
import org.json.*;
import java.net.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.TimeUnit;

public final class NativePush {
  public static final String CLICK="com.mycellios.android.NOTIFICATION", URL="notificationUrl", OWNER="notificationOwner";
  private static final String CHANNEL="mico-activity", RPC="https://www.mycellios.com/agent/rpc/notifications/registerAndroidPush";
  private static final String THREAD_TAG = "mico-thread:";
  private static final int MAX_AVATARS = 128; // Keep equal to MAX_ICONS in the web app.
  private static final String SUMMARY_TAG = "mico-summary:";
  private static final String READ_SEQUENCE = "mycellios.readSequence";
  private static final long READ_WINDOW_MS = 10 * 60_000;
  private static final int MAX_READ_THREADS = 100;
  private static final Handler MAIN = new Handler(Looper.getMainLooper());
  private static final PendingPushNotifications PENDING = new PendingPushNotifications();
  private static boolean foreground;
  private static Runnable backgroundFlush;
  private static android.content.SharedPreferences prefs(Context c){return c.getSharedPreferences("mycellios-native-push",Context.MODE_PRIVATE);}
  public static boolean configured(){return !BuildConfig.FIREBASE_PROJECT_ID.isEmpty() && !BuildConfig.FIREBASE_APP_ID.isEmpty() && !BuildConfig.FIREBASE_API_KEY.isEmpty() && !BuildConfig.FIREBASE_SENDER_ID.isEmpty();}
  public static synchronized void initialize(Context c){
    c.getSystemService(NotificationManager.class).createNotificationChannel(new NotificationChannel(CHANNEL,"Mico activity",NotificationManager.IMPORTANCE_DEFAULT));
    if(!configured())return;
    if(FirebaseApp.getApps(c).isEmpty())FirebaseApp.initializeApp(c,new FirebaseOptions.Builder().setProjectId(BuildConfig.FIREBASE_PROJECT_ID).setApplicationId(BuildConfig.FIREBASE_APP_ID).setApiKey(BuildConfig.FIREBASE_API_KEY).setGcmSenderId(BuildConfig.FIREBASE_SENDER_ID).build());
    FirebaseMessaging.getInstance().setAutoInitEnabled(!owner(c).isEmpty());
  }
  public static boolean allowed(Context c){return c.getSystemService(NotificationManager.class).areNotificationsEnabled() && (Build.VERSION.SDK_INT<33 || c.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)==PackageManager.PERMISSION_GRANTED);}
  public static String owner(Context c){return prefs(c).getString("owner","");}
  public static synchronized void foreground(Context context, boolean value) {
    if (value) {
      foreground = true;
      if (backgroundFlush != null) MAIN.removeCallbacks(backgroundFlush);
      backgroundFlush = null;
      return;
    }
    if (!foreground || backgroundFlush != null) return;
    Context app = context.getApplicationContext();
    backgroundFlush = () -> flush(app);
    // Give a read already in flight one last chance to retire its reply.
    MAIN.postDelayed(backgroundFlush, 500);
  }
  private static synchronized void flush(Context context) {
    foreground = false;
    backgroundFlush = null;
    for (Map<String, String> notice : PENDING.drain(System.currentTimeMillis())) {
      receive(context, notice, false);
    }
  }
  public static synchronized long begin(Context c,String owner){
    clearAvatars(c);
    long epoch=prefs(c).getLong("epoch",0)+1;
    if (!owner.equals(owner(c))) {
      PENDING.clear();
      prefs(c).edit().remove("reads").commit();
      c.getSystemService(NotificationManager.class).cancelAll();
    }
    prefs(c).edit().putLong("epoch",epoch).remove("owner").commit(); return epoch;
  }
  private static File avatarDirectory(Context c) {
    return new File(c.getCacheDir(), "notification-avatars-v1");
  }

  private static void clearAvatars(Context c) {
    File[] files = avatarDirectory(c).listFiles();
    if (files != null) for (File file : files) file.delete();
  }

  static synchronized void saveAvatar(Context c, JSONObject msg) {
    String account = msg.optString("accountId");
    long generation = msg.optLong("epoch", -1);
    if (!account.equals(owner(c)) || generation != epoch(c) || !prefs(c).getBoolean("preview", false)) return;
    String key = NotificationPolicy.avatarKey(account, generation, msg.optString("spaceId"),
        msg.optString("botId"), msg.optString("avatarVersion"));
    String png = msg.optString("png");
    if (key == null || png.length() > 65536 ||
        !png.startsWith("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABg")) return;
    try {
      byte[] bytes = Base64.getDecoder().decode(png.substring("data:image/png;base64,".length()));
      Bitmap bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
      if (bitmap == null || bitmap.getWidth() != 96 || bitmap.getHeight() != 96) return;
      File directory = avatarDirectory(c);
      if (!directory.isDirectory() && !directory.mkdir()) return;
      File destination = new File(directory, key);
      try (FileOutputStream stream = new FileOutputStream(destination)) {
        bitmap.compress(Bitmap.CompressFormat.PNG, 100, stream);
      }
      File[] files = directory.listFiles();
      if (files != null && files.length > MAX_AVATARS) {
        Arrays.sort(files, Comparator.comparingLong(File::lastModified));
        for (int i = 0; i < files.length - MAX_AVATARS; i++) files[i].delete();
      }
    } catch (IOException | RuntimeException ignored) { /* Optional local artwork. */ }
  }

  public static synchronized void clear(Context c){
    clearAvatars(c);
    PENDING.clear();
    prefs(c).edit().putLong("epoch",prefs(c).getLong("epoch",0)+1).remove("owner").remove("receipts").remove("requests").remove("closedRequests").remove("reads").commit();
    c.getSystemService(NotificationManager.class).cancelAll();
    WorkManager.getInstance(c).cancelUniqueWork("mycellios-push-registration");
    if(configured()) { FirebaseMessaging.getInstance().setAutoInitEnabled(false); FirebaseMessaging.getInstance().deleteToken(); }
  }
  public static synchronized void preferences(Context c,JSONObject value){
    if (!value.optBoolean("preview", false)) clearAvatars(c);
    long until=NotificationPolicy.pauseUntil(value.optLong("mutedUntil",0),System.currentTimeMillis());
    prefs(c).edit().putBoolean("preview",value.optBoolean("preview",false)).putBoolean("sound",value.optBoolean("sound",true))
      .putBoolean("attention",value.optBoolean("attentionOnly",false)).putLong("mutedUntil",until).commit();
  }
  /** Runs off the main thread. 401/403 are permanent; no token is ever returned to JavaScript. */
  public static boolean register(Context c,String account,long epoch) throws Exception {
    if(!configured() || !allowed(c))throw new IOException("Android notifications are not configured or allowed.");
    initialize(c);
    String cookies=CookieManager.getInstance().getCookie("https://www.mycellios.com/agent/");
    if(cookies==null || cookies.isEmpty())throw new SecurityException("Sign in again before enabling notifications.");
    String token=Tasks.await(FirebaseMessaging.getInstance().getToken(),25,TimeUnit.SECONDS);
    if(token==null || token.length()<20 || token.length()>4096)throw new IOException("Could not obtain an Android push token.");
    HttpURLConnection conn=(HttpURLConnection)new URL(RPC).openConnection();
    conn.setInstanceFollowRedirects(false);conn.setConnectTimeout(10000);conn.setReadTimeout(15000);conn.setRequestMethod("POST");conn.setDoOutput(true);
    conn.setRequestProperty("Cookie",cookies);conn.setRequestProperty("Origin","https://www.mycellios.com");conn.setRequestProperty("Content-Type","application/json");
    byte[] body=new JSONObject().put("json",new JSONObject().put("token",token).put("expectedUserId",account).put("projectId",BuildConfig.FIREBASE_PROJECT_ID)).toString().getBytes(StandardCharsets.UTF_8);
    try {
      conn.setFixedLengthStreamingMode(body.length);try(OutputStream out=conn.getOutputStream()){out.write(body);}
      int status=conn.getResponseCode();
      if(status==401 || status==403)throw new SecurityException("Sign in again before enabling notifications.");
      if(status!=200)throw new IOException("The server could not register Android push.");
      ByteArrayOutputStream bytes=new ByteArrayOutputStream();try(InputStream in=conn.getInputStream()){byte[] chunk=new byte[1024];int count;while((count=in.read(chunk))!=-1){if(bytes.size()+count>16384)throw new IOException("Invalid registration response.");bytes.write(chunk,0,count);}}
      if(!new JSONObject(bytes.toString("UTF-8")).getJSONObject("json").optBoolean("ok"))throw new IOException("Android push registration was not confirmed.");
      synchronized(NativePush.class){
        if(epoch!=prefs(c).getLong("epoch",0) || !cookies.equals(CookieManager.getInstance().getCookie("https://www.mycellios.com/agent/")))return false;
        prefs(c).edit().putString("owner",account).commit(); FirebaseMessaging.getInstance().setAutoInitEnabled(true);
      }
      return true;
    } finally { conn.disconnect(); }
  }
  public static void scheduleRefresh(Context c){
    if(owner(c).isEmpty() || !configured() || !allowed(c))return;
    WorkManager.getInstance(c).enqueueUniqueWork("mycellios-push-registration",ExistingWorkPolicy.REPLACE,
      new OneTimeWorkRequest.Builder(PushRegistrationWorker.class).setConstraints(new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()).setBackoffCriteria(BackoffPolicy.EXPONENTIAL,30,TimeUnit.SECONDS).build());
  }
  public static long epoch(Context c){return prefs(c).getLong("epoch",0);}
  public static synchronized void receive(Context c,Map<String,String> data,boolean test){
    if("dismiss".equals(data.get("type"))){dismiss(c,data);return;}
    long now = System.currentTimeMillis();
    String url=NotificationPolicy.target(data,owner(c),now);
    if(url==null || !allowed(c))return;
    android.content.SharedPreferences prefs=prefs(c);
    if(!test && (prefs.getLong("mutedUntil",0)>System.currentTimeMillis() || prefs.getBoolean("attention",false)&&"completion".equals(data.get("kind"))))return;
    try {
      String request=data.get("requestId");
      if(request!=null && new JSONObject(prefs.getString("closedRequests","{}")).optLong(request,0)>System.currentTimeMillis())return;
      JSONArray receipts=new JSONArray(prefs.getString("receipts","[]"));
      for(int i=0;i<receipts.length();i++)if(data.get("deliveryId").equals(receipts.optString(i)))return;
      String thread = data.get("threadId");
      int replySeq = NotificationPolicy.replySeq(data);
      if (replySeq >= 0 && readThrough(prefs, data.get("spaceId"), thread, now) >= replySeq) return;
      if (!test && foreground) {
        PENDING.retain(data, now);
        return;
      }
      if(test)url="https://www.mycellios.com/agent/app";
      Intent intent = new Intent(c, MainActivity.class).setAction(CLICK)
        .setData(Uri.parse("mycellios-notification:" + thread))
        .putExtra(URL, url).putExtra(OWNER, owner(c))
        .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
      PendingIntent click = PendingIntent.getActivity(c, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
      boolean preview=prefs.getBoolean("preview",false) && !NativeAppLock.enabled(c);
      boolean es=c.getResources().getConfiguration().getLocales().get(0).getLanguage().equals("es");
      String body=preview||test?NotificationPolicy.text(data.get("body"),180):NotificationPolicy.hiddenBody(data.get("kind"),es);
      String count = data.get("reminderCount");
      if (preview && es && "help".equals(data.get("kind")) && count != null && count.matches("[1-9][0-9]{0,3}")) {
        body = "1".equals(count) ? "Tienes una solicitud pendiente." : "Tienes " + count + " solicitudes pendientes.";
      }
      NotificationManager manager = c.getSystemService(NotificationManager.class);
      String group = test ? null : NotificationPolicy.group(data);
      Bundle metadata = new Bundle();
      metadata.putInt(READ_SEQUENCE, replySeq);
      NotificationCompat.Builder notice = new NotificationCompat.Builder(c, CHANNEL).setSmallIcon(R.drawable.ic_notification)
        .setContentTitle(preview ? NotificationPolicy.text(data.get("title"), 100) : "Mycellios")
        .setContentText(body).setStyle(new NotificationCompat.BigTextStyle().bigText(body))
        .setContentIntent(click).setAutoCancel(true).setOnlyAlertOnce(true)
        .setVisibility(Notification.VISIBILITY_PRIVATE).addExtras(metadata);
      String key = NotificationPolicy.previewKey(data, owner(c), epoch(c), preview && !test);
      if (key != null) {
        File file = new File(avatarDirectory(c), key);
        if (file.isFile()) {
          Bitmap icon = BitmapFactory.decodeFile(file.getPath());
          if (icon != null) notice.setLargeIcon(icon);
        }
      }
      if (!prefs.getBoolean("sound", true) || ("completion".equals(data.get("kind")) && "true".equals(data.get("silent")))) notice.setSilent(true);
      if (group != null) notice.setGroup(group).setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN);
      manager.cancel(thread.hashCode()); // Remove the untagged notice from an older app version.
      manager.notify(THREAD_TAG + thread, 0, notice.build());
      if (group != null) postGroupSummary(c, manager, group, es);
      rememberRequest(c, thread, test ? null : request);
      JSONArray next=new JSONArray();for(int i=Math.max(0,receipts.length()-99);i<receipts.length();i++)next.put(receipts.get(i));next.put(data.get("deliveryId"));prefs.edit().putString("receipts",next.toString()).commit();
    } catch(Exception ignored){ /* Payload and credentials must not enter Android logs. */ }
  }
  private static void postGroupSummary(Context context, NotificationManager manager, String group, boolean es) {
    Notification summary = new NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(R.drawable.ic_notification).setContentTitle("Mycellios")
      .setContentText(es ? "Actividad de Micos" : "Mico activity")
      .setVisibility(Notification.VISIBILITY_PRIVATE).setGroup(group).setGroupSummary(true)
      .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN).setOnlyAlertOnce(true).build();
    manager.notify(SUMMARY_TAG + group, 0, summary);
  }

  private static String readKey(String space, String thread) {
    return space + ":" + thread;
  }

  private static int readThrough(android.content.SharedPreferences prefs, String space, String thread, long now)
      throws JSONException {
    JSONObject read = new JSONObject(prefs.getString("reads", "{}")).optJSONObject(readKey(space, thread));
    return read != null && read.optLong("until", 0) > now ? read.optInt("seq", -1) : -1;
  }

  public static synchronized void markChatRead(Context context, JSONObject message) throws JSONException {
    String account = message.optString("accountId");
    String space = message.optString("spaceId");
    String thread = message.optString("threadId");
    Object seq = message.opt("throughSeq");
    if (!NotificationPolicy.id(account) || !account.equals(owner(context)) ||
        !NotificationPolicy.id(space) || !NotificationPolicy.id(thread) || !(seq instanceof Integer) || (int) seq < 0) return;

    long now = System.currentTimeMillis();
    var prefs = prefs(context);
    JSONObject reads = new JSONObject(prefs.getString("reads", "{}"));
    Iterator<String> keys = reads.keys();
    while (keys.hasNext()) {
      if (reads.getJSONObject(keys.next()).optLong("until", 0) <= now) keys.remove();
    }
    int through = Math.max((int) seq, readThrough(prefs, space, thread, now));
    String key = readKey(space, thread);
    reads.remove(key);
    reads.put(key, new JSONObject().put("seq", through).put("until", now + READ_WINDOW_MS));
    while (reads.length() > MAX_READ_THREADS) reads.remove(reads.keys().next());
    prefs.edit().putString("reads", reads.toString()).commit();
    PENDING.removeRead(space, thread, through);

    NotificationManager manager = context.getSystemService(NotificationManager.class);
    StatusBarNotification[] active = manager.getActiveNotifications();
    for (StatusBarNotification entry : active) {
      if (!(THREAD_TAG + thread).equals(entry.getTag())) continue;
      int shown = entry.getNotification().extras.getInt(READ_SEQUENCE, -1);
      if (shown >= 0 && shown <= through) cancelNotice(manager, entry, active);
      break;
    }
  }

  private static void cancelNotice(NotificationManager manager, StatusBarNotification child, StatusBarNotification[] active) {
    manager.cancel(child.getTag(), child.getId());
    String group = child.getNotification().getGroup();
    if (group == null) return;
    for (StatusBarNotification other : active) {
      if (!child.getKey().equals(other.getKey()) && other.getTag() != null && other.getTag().startsWith(THREAD_TAG) &&
          group.equals(other.getNotification().getGroup())) return;
    }
    manager.cancel(SUMMARY_TAG + group, 0);
  }

  /** Which request each thread's notice shows, so only that notice closes when it is answered. */
  private static void rememberRequest(Context c,String thread,String request){
    try {
      JSONObject requests=new JSONObject(prefs(c).getString("requests","{}"));
      requests.remove(thread);
      if(request!=null && request.matches("[a-zA-Z0-9_-]{1,160}"))requests.put(thread,request);
      while(requests.length()>100){java.util.Iterator<String> keys=requests.keys();if(!keys.hasNext())break;requests.remove(keys.next());}
      prefs(c).edit().putString("requests",requests.toString()).commit();
    } catch(Exception ignored){ /* Only notice bookkeeping; never logged. */ }
  }
  private static void dismiss(Context c,Map<String,String> data){
    String thread=NotificationPolicy.dismissal(data,owner(c),System.currentTimeMillis());
    if(thread==null)return;
    try {
      JSONObject requests=new JSONObject(prefs(c).getString("requests","{}"));
      String request=data.get("requestId");
      JSONObject closed=new JSONObject(prefs(c).getString("closedRequests","{}"));
      long now=System.currentTimeMillis();
      Iterator<String> keys=closed.keys();
      while(keys.hasNext())if(closed.optLong(keys.next(),0)<=now)keys.remove();
      closed.put(request,Long.parseLong(data.get("expiresAt")));
      while(closed.length()>100)closed.remove(closed.keys().next());
      android.content.SharedPreferences.Editor editor=prefs(c).edit().putString("closedRequests",closed.toString());
      PENDING.removeRequest(thread, request);
      if(request.equals(requests.optString(thread,null))){
        NotificationManager manager = c.getSystemService(NotificationManager.class);
        StatusBarNotification[] active = manager.getActiveNotifications();
        for (StatusBarNotification entry : active) {
          if ((THREAD_TAG + thread).equals(entry.getTag())) {
            cancelNotice(manager, entry, active);
            break;
          }
        }
        manager.cancel(thread.hashCode());
        requests.remove(thread);
        editor.putString("requests",requests.toString());
      }
      editor.commit();
    } catch(Exception ignored){ /* Payload and credentials must not enter Android logs. */ }
  }
  public static void test(Context c) throws Exception {
    if(owner(c).isEmpty() || !allowed(c))throw new IOException("Enable and register Android notifications first.");
    Map<String,String> data=new HashMap<>();data.put("version","1");data.put("deliveryId",java.util.UUID.randomUUID().toString().replace("-","")+java.util.UUID.randomUUID().toString().replace("-",""));
    data.put("accountId",owner(c));data.put("botId","test");data.put("threadId","test");data.put("spaceId","personal");data.put("kind","help");data.put("title","Mycellios");data.put("body","Notifications test");data.put("expiresAt",String.valueOf(System.currentTimeMillis()+300000));receive(c,data,true);
  }
}
