package com.mycellios.android;
import static org.junit.Assert.*;
import java.util.Base64;
import org.junit.Test;
public class SharePolicyTest {
 @Test public void acceptsOnlyShareActions() {
  assertTrue(SharePolicy.shareAction("android.intent.action.SEND"));
  assertTrue(SharePolicy.shareAction("android.intent.action.SEND_MULTIPLE"));
  assertFalse(SharePolicy.shareAction("android.intent.action.VIEW"));
  assertFalse(SharePolicy.shareAction(null));
 }
 @Test public void boundsSharedText() {
  assertEquals("",SharePolicy.boundText(null));
  assertEquals("hello",SharePolicy.boundText("  hello \n"));
  assertEquals(SharePolicy.TEXT_MAX,SharePolicy.boundText("a".repeat(SharePolicy.TEXT_MAX+50)).length());
 }
 @Test public void readsOnlyOtherAppsContentProviders() {
  assertTrue(SharePolicy.readableUri("content","com.google.android.apps.photos.contentprovider","com.mycellios.android"));
  assertFalse(SharePolicy.readableUri("file","","com.mycellios.android"));
  assertFalse(SharePolicy.readableUri("content","com.mycellios.android.firebaseinitprovider","com.mycellios.android"));
  assertFalse(SharePolicy.readableUri("content","com.mycellios.android","com.mycellios.android"));
  assertFalse(SharePolicy.readableUri("https","example.com","com.mycellios.android"));
  assertFalse(SharePolicy.readableUri("content",null,"com.mycellios.android"));
 }
 @Test public void sanitizesNames() {
  assertEquals("shared-file",SharePolicy.fileName(null));
  assertEquals("..evilname.txt",SharePolicy.fileName("../evil\u0000name.txt"));
  assertFalse(SharePolicy.fileName("a/b\\c").contains("/"));
  assertEquals(SharePolicy.NAME_MAX,SharePolicy.fileName("x".repeat(400)).length());
 }
 @Test public void admitsComposerTypesAndInfersGenericOnes() {
  assertEquals("image/jpeg",SharePolicy.mimeType("image/jpg","photo"));
  assertEquals("application/pdf",SharePolicy.mimeType("application/pdf","a.bin"));
  assertEquals("text/markdown",SharePolicy.mimeType("application/octet-stream","notes.md"));
  assertEquals("image/png",SharePolicy.mimeType(null,"shot.PNG"));
  assertNull(SharePolicy.mimeType("application/x-msdownload","setup.exe"));
  assertNull(SharePolicy.mimeType("application/vnd.android.package-archive","app.pdf"));
 }
 @Test public void servesOnlyAlignedChunks() {
  byte[] bytes=new byte[SharePolicy.CHUNK_BYTES+10];bytes[SharePolicy.CHUNK_BYTES]=7;
  String first=SharePolicy.chunk(bytes,0);
  assertEquals(SharePolicy.CHUNK_BYTES,Base64.getDecoder().decode(first).length);
  assertTrue(first.length()<65536-200);
  byte[] second=Base64.getDecoder().decode(SharePolicy.chunk(bytes,SharePolicy.CHUNK_BYTES));
  assertEquals(10,second.length);assertEquals(7,second[0]);
  assertNull(SharePolicy.chunk(bytes,5));
  assertNull(SharePolicy.chunk(bytes,-SharePolicy.CHUNK_BYTES));
  assertNull(SharePolicy.chunk(bytes,bytes.length));
  assertNull(SharePolicy.chunk(null,0));
 }
 @Test public void validatesShareIds() {
  assertTrue(SharePolicy.shareId("3f2b0c9e-1d2a-4c5b-8e7f-0a1b2c3d4e5f"));
  assertFalse(SharePolicy.shareId("short"));
  assertFalse(SharePolicy.shareId("bad id with spaces"));
  assertFalse(SharePolicy.shareId(null));
 }
}
