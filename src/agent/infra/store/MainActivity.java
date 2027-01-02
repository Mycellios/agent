package com.mycellios.store;

import android.webkit.*;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import com.mycellios.android.NavigationPolicy;
import java.io.*;
import java.net.URLConnection;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

public final class MainActivity extends BridgeActivity {
    // Keep Capacitor's native origin on localhost. Agent needs its real HTTPS origin
    // for first-party cookies and streaming, but never access to native plugins.
    @Override protected void load() {
        super.load();
        WebView web = bridge.getWebView();
        web.stopLoading();
        // No native permission requests, file capture or popup windows in this preview.
        web.setWebChromeClient(new WebChromeClient());
        for (String name : new String[]{"androidBridge", "CapacitorCookiesAndroidInterface",
                                        "CapacitorHttpAndroidInterface"}) {
            web.removeJavascriptInterface(name);
        }
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.getSettings().setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, false);
        bridge.setWebViewClient(new AgentClient());
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() {
                WebBackForwardList history = web.copyBackForwardList();
                int previous = history.getCurrentIndex() - 1;
                if (previous >= 0 && NavigationPolicy.trustedOrigin(history.getItemAtIndex(previous).getUrl())) {
                    web.goBack();
                } else {
                    finish();
                }
            }
        });
        web.loadUrl("https://www.mycellios.com/agent/app");
    }

    private final class AgentClient extends BridgeWebViewClient {
        AgentClient() { super(MainActivity.this.bridge); }

        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (!request.isForMainFrame()) return false;
            String url = request.getUrl().toString();
            if (url.equals("https://www.mycellios.com/privacy") || url.equals("https://www.mycellios.com/terms")) {
                if (request.hasGesture()) {
                    try {
                        startActivity(new android.content.Intent(android.content.Intent.ACTION_VIEW, request.getUrl()));
                    } catch (android.content.ActivityNotFoundException unavailable) {
                        return false; // Show this exact first-party document in the app instead.
                    }
                }
                return true;
            }
            if (NavigationPolicy.trustedOrigin(url)) return false;
            // Store builds do not launch external checkouts, custom schemes or intents.
            return true;
        }

        @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
            String url = req.getUrl().toString();
            if (!NavigationPolicy.trustedOrigin(url)) {
                return req.isForMainFrame() || "localhost".equals(req.getUrl().getHost()) ? denied() : null;
            }
            if (NavigationPolicy.blockedWorker(url)) return denied();
            if (!"GET".equals(req.getMethod())) return null;
            String path = req.getUrl().getEncodedPath();
            if (req.isForMainFrame() && NavigationPolicy.appRoute(url)) return local("agent.html");
            if (!path.startsWith("/agent/")) return null;
            String file = path.substring(7);
            if (file.isEmpty() || file.contains("..") || !file.matches("[a-zA-Z0-9_./@+-]+")) return null;
            if (file.startsWith("assets/") || file.startsWith("mycellios/") ||
                file.startsWith("app-launch/") || file.startsWith("cadencia/") ||
                file.startsWith("providers/") || file.startsWith("audio/") ||
                file.equals("theme.js") || file.equals("site.webmanifest")) return local(file);
            return null; // Auth, RPC and event streams use WebView's TLS and cookie jar.
        }

        private WebResourceResponse local(String file) {
            String mime = file.endsWith(".js") || file.endsWith(".mjs") ? "text/javascript" :
                file.endsWith(".css") ? "text/css" : file.endsWith(".woff2") ? "font/woff2" :
                file.endsWith(".wasm") ? "application/wasm" : file.endsWith(".svg") ? "image/svg+xml" :
                file.endsWith(".html") ? "text/html" : URLConnection.guessContentTypeFromName(file);
            Map<String,String> headers = new HashMap<>();
            headers.put("X-Content-Type-Options", "nosniff");
            headers.put("Cache-Control", "no-store");
            headers.put("Content-Security-Policy", "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' https://challenges.cloudflare.com; " +
                "style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' https: blob: data:; " +
                "connect-src 'self' wss://www.mycellios.com; worker-src 'self' blob:; media-src 'self' blob:; " +
                "object-src 'none'; base-uri 'none'; frame-src 'self' https://challenges.cloudflare.com");
            try {
                return new WebResourceResponse(mime == null ? "application/octet-stream" : mime,
                    "UTF-8", 200, "OK", headers, getAssets().open("public/" + file));
            } catch (IOException error) { return denied(); }
        }

        private WebResourceResponse denied() {
            return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden",
                Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
        }
    }
}
