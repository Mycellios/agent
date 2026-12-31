package com.mycellios.android;

import java.net.URI;
import java.util.Map;

/** No Android framework dependency: test payload admission and navigation as plain Java. */
public final class NotificationPolicy {
  static boolean id(String value) { return value!=null && value.matches("[a-zA-Z0-9_-]{1,160}"); }
  public static String target(Map<String,String> data,String owner,long now) {
    if(owner==null || owner.isEmpty() || !owner.equals(data.get("accountId")) || !"1".equals(data.get("version")))return null;
    if(data.get("deliveryId")==null || !data.get("deliveryId").matches("[a-f0-9]{64}"))return null;
    try { long expires=Long.parseLong(data.get("expiresAt")); if(expires<=now || expires>now+360000)return null; } catch(Exception e){return null;}
    if(!id(data.get("botId")) || !id(data.get("threadId")) || !id(data.get("spaceId")))return null;
    String group=data.get("groupId"),task=data.get("taskThreadId");
    if(group!=null && !id(group) || task!=null && !id(task))return null;
    String look=data.get("lookRunId");
    if(look!=null && (!id(look) || group!=null || !"completion".equals(data.get("kind"))))return null;
    String path=group!=null?"/agent/app/g/"+group:"/agent/app/"+data.get("botId");
    return "https://www.mycellios.com"+path+"?noticeSpace="+data.get("spaceId")
      +(group==null && task!=null?"&task="+task:"")+(look!=null?"&look="+look:"");
  }
  /** Only a fixed-length digest can reach the private cache as a filename. */
  static String avatarKey(String account, long epoch, String space, String bot, String version) {
    if (!id(account) || epoch <= 0 || !id(space) || !id(bot) ||
        version == null || !version.matches("[a-f0-9]{64}")) return null;
    String key = account + ":" + epoch + ":" + space + ":" + bot + ":" + version;
    try {
      byte[] hash = java.security.MessageDigest.getInstance("SHA-256")
          .digest(key.getBytes(java.nio.charset.StandardCharsets.UTF_8));
      return java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(hash);
    } catch (java.security.NoSuchAlgorithmException ignored) { return null; }
  }

  static String previewKey(Map<String, String> data, String owner, long epoch, boolean preview) {
    if (!preview || owner == null || !owner.equals(data.get("accountId")) || data.containsKey("groupId")) return null;
    return avatarKey(owner, epoch, data.get("spaceId"), data.get("botId"), data.get("avatarVersion"));
  }

  static String group(Map<String, String> data) {
    String group = data.get("groupId");
    return "mico:" + data.get("spaceId") + (group == null ? ":bot:" + data.get("botId") : ":group:" + group);
  }

  static int replySeq(Map<String, String> data) {
    if (!"completion".equals(data.get("kind"))) return -1;
    try {
      return Math.max(-1, Integer.parseInt(data.get("throughSeq")));
    } catch (NumberFormatException e) {
      return -1;
    }
  }

  /** A close for a request answered on another device: the thread whose notice to close, or null. */
  public static String dismissal(Map<String,String> data,String owner,long now) {
    if(!"dismiss".equals(data.get("type")) || owner==null || owner.isEmpty() || !owner.equals(data.get("accountId")) || !"1".equals(data.get("version")))return null;
    if(data.get("deliveryId")==null || !data.get("deliveryId").matches("[a-f0-9]{64}"))return null;
    try { long expires=Long.parseLong(data.get("expiresAt")); if(expires<=now || expires>now+360000)return null; } catch(Exception e){return null;}
    return id(data.get("threadId")) && id(data.get("requestId"))?data.get("threadId"):null;
  }
  /** Saved pause end: a far-future value from "until turned back on" stays; others last at most seven days. */
  public static long pauseUntil(long requested,long now) {
    if(requested>=PAUSED_UNTIL_RESUMED)return Long.MAX_VALUE;
    return Math.min(now+7*86400000L,Math.max(0,requested));
  }
  /** 9999-12-31T23:59:59.999Z, the value the app stores for a pause without an end. */
  public static final long PAUSED_UNTIL_RESUMED=253402300799999L;
  public static boolean clickTarget(String value) {
    if(value==null || value.length()>800 || !NavigationPolicy.trustedOrigin(value))return false;
    try {
      URI uri=URI.create(value);
      if(uri.getRawFragment()!=null || !uri.getRawPath().matches("/agent/app(?:/(?:g/)?[a-zA-Z0-9_-]{1,160})?"))return false;
      java.util.HashSet<String> used=new java.util.HashSet<>();
      if(uri.getRawQuery()!=null)for(String part:uri.getRawQuery().split("&",-1)){
        String[] pair=part.split("=",-1); if(pair.length!=2 || !used.add(pair[0]) || !(pair[0].equals("noticeSpace")||pair[0].equals("task")||pair[0].equals("m")||pair[0].equals("look")) || !id(pair[1]))return false;
      }
      return !used.contains("look") || (used.contains("noticeSpace") && !used.contains("m")
        && uri.getRawPath().matches("/agent/app/[a-zA-Z0-9_-]{1,160}"));
    }catch(Exception e){return false;}
  }
  /** Event-specific system copy contains no Mico name, chat title or message. */
  public static String hiddenBody(String kind, boolean spanish) {
    return switch (kind == null ? "" : kind) {
      case "help" -> spanish ? "Tu Mico espera una respuesta." : "Your Mico is waiting for an answer.";
      case "takeover" -> spanish ? "Tu Mico necesita tu ayuda para continuar." : "Your Mico needs your help to continue.";
      case "completion" -> spanish ? "Tu Mico ha terminado." : "Your Mico has finished.";
      case "usage_limit" -> spanish ? "La tarea se detuvo por un límite de uso." : "A usage limit stopped the task.";
      case "sign_in" -> spanish ? "Vuelve a conectar el proveedor del modelo." : "Reconnect the model provider.";
      case "not_started" -> spanish ? "La tarea no pudo empezar." : "The task could not start.";
      case "helper_failed" -> spanish ? "Una parte de la tarea no se completó." : "Part of the task could not finish.";
      case "failure" -> spanish ? "La tarea se interrumpió." : "The task was interrupted.";
      case "pc_away" -> spanish ? "Hay trabajo esperando a uno de tus PCs." : "Work is waiting for one of your PCs.";
      default -> spanish ? "Tu Mico tiene novedades." : "Your Mico has an update.";
    };
  }
  public static String text(String value,int max) {
    if(value==null)return "";
    String clean=value.replaceAll("[\\p{Cntrl}]"," "); return clean.substring(0,Math.min(max,clean.length()));
  }
}
