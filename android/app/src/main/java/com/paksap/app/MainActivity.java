package com.paksap.app;
import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import androidx.browser.customtabs.CustomTabsIntent;

public class MainActivity extends Activity {
    private static final Uri APP_URL = Uri.parse("https://paksap-production.up.railway.app/");
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        try {
            new CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(this, APP_URL);
        } catch (Exception missingBrowser) {
            try { startActivity(new Intent(Intent.ACTION_VIEW, APP_URL)); }
            catch (Exception noBrowser) {
                new android.app.AlertDialog.Builder(this).setTitle("Browser required")
                    .setMessage("Install a modern browser to use PAKSAP.")
                    .setPositiveButton("Close", (dialog, which) -> finish()).show();
                return;
            }
        }
        finish();
    }
}
