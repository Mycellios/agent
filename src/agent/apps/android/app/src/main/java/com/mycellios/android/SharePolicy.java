package com.mycellios.android;

import java.util.Base64;
import java.util.Locale;

/**
 * Bounds for content from Android's share sheet. Shared items become an editable
 * draft in the packaged chat page; nothing here sends a message.
 */
public final class SharePolicy {
  public static final int TEXT_MAX=32000, TITLE_MAX=500, NAME_MAX=255, MAX_FILES=20, MESSAGE_MAX=64000;
  public static final long FILE_MAX_BYTES=10L*1024*1024, TOTAL_MAX_BYTES=50L*1024*1024, TTL_MS=120000;
  /** 45,000 bytes is 60,000 base64 characters, below the page's 64 KiB message bound. */
  public static final int CHUNK_BYTES=45000;
  private static final String[] TYPES={"image/jpeg","image/png","image/webp","image/gif","audio/mpeg","audio/wav","audio/ogg","audio/mp4","video/mp4","application/pdf","text/plain","text/markdown","text/csv","text/html","application/json","application/zip","application/vnd.openxmlformats-officedocument.wordprocessingml.document"};
  private SharePolicy() {}

  public static boolean shareAction(String action) {
    return "android.intent.action.SEND".equals(action) || "android.intent.action.SEND_MULTIPLE".equals(action);
  }

  public static String boundText(CharSequence value) {
    return boundText(value,TEXT_MAX);
  }

  public static String boundText(CharSequence value,int max) {
    if (value==null) return "";
    String text=value.toString();
    return text.substring(0,Math.min(max,text.length())).trim();
  }

  /** Only another app's content provider; never file: paths or this app's own providers. */
  public static boolean readableUri(String scheme,String authority,String ownPackage) {
    if (!"content".equals(scheme) || authority==null || authority.isEmpty()) return false;
    return !authority.equals(ownPackage) && !authority.startsWith(ownPackage+".");
  }

  public static String fileName(String raw) {
    String name=raw==null?"":raw.replaceAll("[\\u0000-\\u001f\\u007f/\\\\]","").trim();
    if (name.isEmpty()) name="shared-file";
    return name.substring(0,Math.min(NAME_MAX,name.length()));
  }

  /** The composer's attachment types; a generic or missing type is inferred from the name. */
  public static String mimeType(String raw,String name) {
    String type=raw==null?"":raw.toLowerCase(Locale.ROOT).split(";",2)[0].trim();
    if (type.equals("image/jpg")) type="image/jpeg";
    if (type.equals("audio/x-wav")) type="audio/wav";
    for (String allowed:TYPES) if (allowed.equals(type)) return type;
    String lower=name==null?"":name.toLowerCase(Locale.ROOT);
    String[][] byExtension={{".jpg","image/jpeg"},{".jpeg","image/jpeg"},{".png","image/png"},{".webp","image/webp"},{".gif","image/gif"},{".mp3","audio/mpeg"},{".wav","audio/wav"},{".ogg","audio/ogg"},{".m4a","audio/mp4"},{".mp4","video/mp4"},{".pdf","application/pdf"},{".txt","text/plain"},{".md","text/markdown"},{".csv","text/csv"},{".html","text/html"},{".json","application/json"},{".zip","application/zip"},{".docx","application/vnd.openxmlformats-officedocument.wordprocessingml.document"}};
    if (type.isEmpty() || type.equals("application/octet-stream") || type.endsWith("/*")) {
      for (String[] entry:byExtension) if (lower.endsWith(entry[0])) return entry[1];
    }
    return null;
  }

  /** One base64 chunk at an aligned offset, or null for an offset the page should not ask. */
  public static String chunk(byte[] bytes,long offset) {
    if (bytes==null || offset<0 || offset>=bytes.length || offset%CHUNK_BYTES!=0) return null;
    int start=(int)offset,end=Math.min(bytes.length,start+CHUNK_BYTES);
    byte[] part=new byte[end-start];
    System.arraycopy(bytes,start,part,0,part.length);
    return Base64.getEncoder().encodeToString(part);
  }

  public static boolean shareId(String value) {
    return value!=null && value.matches("[a-zA-Z0-9-]{8,64}");
  }
}
