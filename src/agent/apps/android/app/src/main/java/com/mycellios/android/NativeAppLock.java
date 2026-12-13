package com.mycellios.android;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.os.Build;
import android.os.CancellationSignal;
import android.provider.Settings;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

final class NativeAppLock {
  static final int CREDENTIAL_REQUEST = 6;
  private static final String PREFERENCES = "mycellios-app-lock";
  private static final String ENABLED = "enabled";

  interface Result { void complete(boolean confirmed); }

  private final Activity activity;
  private final WebView web;
  private final Runnable onUnlock;
  private final AppLockGate gate;
  private final ScrollView cover;
  private final TextView hint;
  private final Button unlock;
  private CancellationSignal cancellation;
  private AppLockGate.Action challenge;
  private Result completion;
  private boolean destroyed;

  static boolean enabled(Context context) {
    return context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).getBoolean(ENABLED, false);
  }

  NativeAppLock(Activity activity, FrameLayout frame, WebView web, Runnable onUnlock) {
    this.activity = activity;
    this.web = web;
    this.onUnlock = onUnlock;
    gate = new AppLockGate(enabled(activity));

    cover = new ScrollView(activity);
    cover.setBackgroundColor(0xfff8f6f2);
    cover.setFillViewport(true);
    cover.setClickable(true);
    LinearLayout column = new LinearLayout(activity);
    column.setOrientation(LinearLayout.VERTICAL);
    column.setGravity(Gravity.CENTER);
    column.setPadding(dp(28), dp(32), dp(28), dp(32));

    TextView title = new TextView(activity);
    title.setText(R.string.app_lock_title);
    title.setTextColor(0xff242623);
    title.setTextSize(24);
    title.setGravity(Gravity.CENTER);
    title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
    if (Build.VERSION.SDK_INT >= 28) title.setAccessibilityHeading(true);
    column.addView(title);

    hint = new TextView(activity);
    hint.setTextColor(0xff555952);
    hint.setTextSize(16);
    hint.setGravity(Gravity.CENTER);
    LinearLayout.LayoutParams hintLayout = new LinearLayout.LayoutParams(-2, -2);
    hintLayout.topMargin = dp(10);
    column.addView(hint, hintLayout);

    unlock = new Button(activity);
    unlock.setAllCaps(false);
    unlock.setTextColor(0xffffffff);
    unlock.setMinimumHeight(dp(48));
    unlock.setPadding(dp(22), 0, dp(22), 0);
    GradientDrawable fill = new GradientDrawable();
    fill.setColor(0xff303c2f);
    fill.setCornerRadius(dp(10));
    unlock.setBackground(new android.graphics.drawable.RippleDrawable(
        ColorStateList.valueOf(0x33ffffff), fill, null));
    unlock.setOnClickListener(view -> {
      if (deviceSecure()) authenticate(AppLockGate.Action.UNLOCK, null);
      else activity.startActivity(new Intent(Settings.ACTION_SECURITY_SETTINGS));
    });
    LinearLayout.LayoutParams buttonLayout = new LinearLayout.LayoutParams(-2, -2);
    buttonLayout.topMargin = dp(24);
    column.addView(unlock, buttonLayout);
    cover.addView(column, new ScrollView.LayoutParams(-1, -1));
    cover.setVisibility(View.GONE);
    frame.addView(cover, new FrameLayout.LayoutParams(-1, -1));
    render();
  }

  boolean enabled() { return gate.enabled(); }
  boolean locked() { return gate.locked(); }
  boolean deviceSecure() {
    KeyguardManager manager = activity.getSystemService(KeyguardManager.class);
    return manager != null && manager.isDeviceSecure();
  }

  void background() {
    gate.background();
    render();
  }

  void foreground() { render(); }

  void change(boolean enabled, Result result) {
    if (gate.enabled() == enabled) {
      result.complete(true);
      return;
    }
    authenticate(enabled ? AppLockGate.Action.ENABLE : AppLockGate.Action.DISABLE, result);
  }

  @SuppressWarnings("deprecation")
  private void authenticate(AppLockGate.Action action, Result result) {
    if (!deviceSecure() || !gate.begin(action)) {
      if (result != null) result.complete(false);
      return;
    }
    challenge = action;
    completion = result;
    render();
    try {
      if (Build.VERSION.SDK_INT >= 30) {
        CancellationSignal signal = new CancellationSignal();
        cancellation = signal;
        int methods = BiometricManager.Authenticators.BIOMETRIC_STRONG
            | BiometricManager.Authenticators.DEVICE_CREDENTIAL;
        BiometricPrompt prompt = new BiometricPrompt.Builder(activity)
            .setTitle(activity.getString(R.string.app_lock_title))
            .setAllowedAuthenticators(methods)
            .build();
        prompt.authenticate(signal, activity.getMainExecutor(),
            new BiometricPrompt.AuthenticationCallback() {
              @Override public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult ignored) {
                if (cancellation == signal) finish(true);
              }
              @Override public void onAuthenticationError(int code, CharSequence message) {
                if (cancellation == signal) finish(false);
              }
            });
      } else {
        KeyguardManager manager = activity.getSystemService(KeyguardManager.class);
        Intent intent = manager.createConfirmDeviceCredentialIntent(
            activity.getString(R.string.app_lock_title), activity.getString(R.string.app_lock_hint));
        if (intent == null) finish(false);
        else activity.startActivityForResult(intent, CREDENTIAL_REQUEST);
      }
    } catch (RuntimeException failure) {
      finish(false);
    }
  }

  void credentialResult(int resultCode) {
    if (Build.VERSION.SDK_INT < 30 && challenge != null) finish(resultCode == Activity.RESULT_OK);
  }

  private void finish(boolean confirmed) {
    AppLockGate.Action action = challenge;
    if (destroyed || action == null) return;
    Result result = completion;
    challenge = null;
    completion = null;
    cancellation = null;
    boolean accepted = confirmed && deviceSecure();
    if (accepted && action != AppLockGate.Action.UNLOCK) {
      SharedPreferences settings = activity.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE);
      accepted = settings.edit().putBoolean(ENABLED, action == AppLockGate.Action.ENABLE).commit();
    }
    boolean unlocked = gate.finish(action, accepted);
    render();
    if (result != null) result.complete(unlocked);
    if (unlocked) onUnlock.run();
  }

  void destroy() {
    destroyed = true;
    if (cancellation != null) cancellation.cancel();
  }

  private void render() {
    if (gate.enabled()) activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
    else activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
    boolean locked = gate.locked();
    boolean wasVisible = cover.getVisibility() == View.VISIBLE;
    web.setVisibility(locked ? View.INVISIBLE : View.VISIBLE);
    web.setImportantForAccessibility(locked ? View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS :
        View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
    cover.setVisibility(locked ? View.VISIBLE : View.GONE);
    if (!locked) return;
    boolean secure = deviceSecure();
    hint.setText(secure ? R.string.app_lock_hint : R.string.app_lock_needs_credential);
    unlock.setText(secure ? R.string.app_lock_unlock : R.string.app_lock_settings);
    unlock.setEnabled(!gate.pending());
    if (!wasVisible) unlock.requestFocus();
  }

  private int dp(int value) {
    return Math.round(value * activity.getResources().getDisplayMetrics().density);
  }
}
